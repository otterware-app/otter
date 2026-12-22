import * as Option from "effect/Option";
import { readableItems } from "@otter/shared/schema";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";

import { attempt, evaluate } from "@otter/shared/effects";
/**
 * The account's store (contracts' agent-sync.ts: preferences, mailboxes, agents and chats), in its
 * UserHub's SQLite: an entry per
 * key, numbered by the write that last changed it, so a device takes what changed since its last
 * number. Agents' secrets are sealed with a key only the relay holds: storage alone can't reveal
 * them, and the relay opens them for the account's own devices.
 */

import {
  AGENT_SYNC_PAGE,
  applyMutation,
  mailboxKey,
  prefKey,
  prefixEnd,
  type AgentChange,
  type AgentMutation,
  type AgentStore,
  type AgentSyncRequest,
  type AgentSyncResponse,
  type MailboxRecord,
} from "@otter/contracts/agent-sync";
import { EncryptJWT, jwtDecrypt } from "jose";

import { derivedKey } from "./keys.ts";

const PAGE_BYTES = 2_000_000;

const sealKey = (secret: string) => derivedKey(secret, "otter agent secrets");

const seal = Effect.fnUntraced(function* (
  secret: string,
  userId: string,
  value: string,
): Effect.fn.Return<string, Error> {
  const secretKey = yield* sealKey(secret);
  return yield* attempt(() =>
    new EncryptJWT({ value })
      .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
      .setSubject(userId)
      .encrypt(secretKey),
  );
});

const open = Effect.fnUntraced(function* (
  secret: string,
  userId: string,
  sealed: string,
): Effect.fn.Return<string | null, Error> {
  return yield* Effect.gen(function* () {
    const secretKey = yield* sealKey(secret);
    const { payload } = yield* attempt(() =>
      jwtDecrypt(sealed, secretKey, {
        subject: userId,
      }),
    );
    return typeof payload.value === "string" ? payload.value : null;
  }).pipe(Effect.orElseSucceed(() => null));
});

const isSecret = (key: string) => key.startsWith("secret/");

export class AgentData {
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly secret: string,
  ) {
    storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS agent_data (key TEXT PRIMARY KEY, version INTEGER NOT NULL, value TEXT);
      CREATE INDEX IF NOT EXISTS agent_data_version ON agent_data (version);
      CREATE TABLE IF NOT EXISTS agent_clients (id TEXT PRIMARY KEY, last INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_state (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
    `);
  }

  private get sql() {
    return this.storage.sql;
  }

  head(): number {
    return Number(
      this.sql.exec("SELECT value FROM agent_state WHERE key = 'head'").toArray()[0]?.value ?? 0,
    );
  }

  private store(): AgentStore {
    let version = this.head();
    const sql = this.sql;
    const range = (prefix: string) =>
      sql
        .exec("SELECT key FROM agent_data WHERE key >= ? AND key < ?", prefix, prefixEnd(prefix))
        .toArray()
        .map((row) => String(row.key));
    return {
      get(key) {
        const row = sql.exec("SELECT value FROM agent_data WHERE key = ?", key).toArray()[0];
        if (!row) return undefined;
        return row.value === null ? null : JSON.parse(String(row.value));
      },
      set(key, value) {
        version += 1;
        sql.exec(
          `INSERT INTO agent_data (key, version, value) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET version = excluded.version, value = excluded.value`,
          key,
          version,
          value === null ? null : JSON.stringify(value),
        );
        sql.exec(
          "INSERT INTO agent_state (key, value) VALUES ('head', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
          version,
        );
      },
      turnKeys: (chat) => range(`turn/${chat}/`),
      removeTurns(chat) {
        const prefix = `turn/${chat}/`;
        sql.exec("DELETE FROM agent_data WHERE key >= ? AND key < ?", prefix, prefixEnd(prefix));
      },
      deviceKeys: (agent) => range(`agent-device/${agent}/`),
      secretKeys: (agent) => range(`secret/${agent}/`),
    };
  }

  /** The secrets sealed before anything is written: the writes themselves don't wait. */
  private sealed(userId: string, mutation: AgentMutation) {
    return Effect.gen({ self: this }, function* () {
      if (mutation.op !== "secret.set" || mutation.value === null) return mutation;
      return { ...mutation, value: yield* seal(this.secret, userId, mutation.value) };
    });
  }

  sync(userId: string, request: AgentSyncRequest): Effect.Effect<AgentSyncResponse, Error> {
    return Effect.gen({ self: this }, function* () {
      const last = () =>
        Number(
          this.sql.exec("SELECT last FROM agent_clients WHERE id = ?", request.client).toArray()[0]
            ?.last ?? 0,
        );
      const applied = yield* evaluate(last);
      const fresh = request.mutations.filter((m) => m.id > applied);
      const sealed = yield* Effect.forEach(fresh, (m) => this.sealed(userId, m.mutation), {
        concurrency: 6,
      });
      // Sealing waited: another request may have applied some of these since.
      const { lastMutationId, rows, head } = yield* evaluate(() => {
        const already = last();
        const store = this.store();
        this.storage.transactionSync(() => {
          fresh.forEach((m, i) => {
            if (m.id > already) applyMutation(store, sealed[i]);
          });
          const newest = Math.max(already, ...request.mutations.map((m) => m.id));
          if (newest > already)
            this.sql.exec(
              `INSERT INTO agent_clients (id, last) VALUES (?, ?)
           ON CONFLICT(id) DO UPDATE SET last = excluded.last`,
              request.client,
              newest,
            );
        });
        const lastMutationId = last();
        const rows = this.sql
          .exec(
            "SELECT key, version, value FROM agent_data WHERE version > ? ORDER BY version LIMIT ?",
            request.since,
            AGENT_SYNC_PAGE + 1,
          )
          .toArray();
        // Read with the rows: opening secrets waits, and a write meanwhile isn't in them.
        return { lastMutationId, rows, head: this.head() };
      });
      const changes: AgentChange[] = [];
      let size = 0;
      let version = request.since;
      for (const row of rows.slice(0, AGENT_SYNC_PAGE)) {
        if (changes.length && size > PAGE_BYTES) break;
        const key = String(row.key);
        const raw = row.value === null ? null : String(row.value);
        size += key.length + (raw?.length ?? 4);
        let value: unknown = raw === null ? null : yield* evaluate(() => JSON.parse(raw));
        if (isSecret(key) && typeof value === "string")
          value = yield* open(this.secret, userId, value);
        changes.push({ key, value });
        version = Number(row.version);
      }
      const more = changes.length < rows.length;
      return {
        version: more ? version : Math.max(version, head),
        lastMutationId,
        changes,
        more,
      };
    });
  }

  /** What the relay kept apart before the store held everything, once: see `oldAccountData`. */
  importAccount(mutations: AgentMutation[]): void {
    if (this.importedAccount()) return;
    const store = this.store();
    this.storage.transactionSync(() => {
      for (const mutation of mutations) {
        const key =
          mutation.op === "pref.set"
            ? prefKey(mutation.name)
            : mutation.op === "mailbox.add"
              ? mailboxKey(mutation.mailbox.email)
              : null;
        if (key && store.get(key) === undefined) applyMutation(store, mutation);
      }
      this.sql.exec("INSERT INTO agent_state (key, value) VALUES ('account-imported', 1)");
    });
  }

  importedAccount(): boolean {
    return (
      this.sql.exec("SELECT 1 FROM agent_state WHERE key = 'account-imported'").toArray().length > 0
    );
  }

  /** One preference, as the account has it. */
  preference(name: string): unknown {
    return this.store().get(prefKey(name)) ?? undefined;
  }
}

type OldMailbox = {
  email: string;
  provider: string;
  imap: string | null;
  name: string | null;
  picture: string | null;
  display_name: string | null;
  color: string | null;
  custom_picture: string | null;
  alias_pictures: string | null;
  linked_at: number;
};

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const record = (value: unknown) => (object(value) ? value : {});
// Import these opaque fields once, including formats used by other app versions.
const settings = S.decodeUnknownOption(
  S.declare((value): value is NonNullable<MailboxRecord["imap"]> => object(value)),
);
const pictures = S.decodeUnknownOption(
  S.declare((value): value is NonNullable<MailboxRecord["aliasPictures"]> => object(value)),
);
const senders = S.decodeUnknownOption(readableItems(S.String));
const hasAddress = S.is(S.Struct({ address: S.String }));
const aliases = S.decodeUnknownOption(
  readableItems(
    S.declare((value): value is NonNullable<MailboxRecord["aliasMailboxes"]>[number] =>
      hasAddress(value),
    ),
  ),
);
/**
 * The account's preferences document (D1 `preferences`: sections each device replaced whole) and
 * its mailboxes' profiles (D1 `linked_accounts`), as the store's entries.
 */
export function oldAccountData(preferences: unknown, mailboxes: OldMailbox[]): AgentMutation[] {
  const old = record(preferences);
  const mutations: AgentMutation[] = [];
  const pref = (name: string, value: unknown) => {
    if (value !== undefined && value !== null) mutations.push({ op: "pref.set", name, value });
  };
  for (const [key, value] of Object.entries(record(old.settings))) pref(`settings:${key}`, value);
  if (typeof old.usage === "boolean") pref("settings:usageAnalytics", old.usage);
  if (Array.isArray(old.keybindings)) pref("keybindings", old.keybindings);
  for (const [key, value] of Object.entries(record(old.ui)))
    if (typeof value === "string") pref(key, value);
  const signatures = record(old.signatures);
  const sendAs = record(old.sendAs);
  const aliasMailboxes = record(old.aliasMailboxes);
  const json = (text: string | null): unknown => (text ? JSON.parse(text) : undefined);
  for (const row of mailboxes) {
    const email = row.email.toLowerCase();
    const provider = row.provider === "imap" || row.provider === "outlook" ? row.provider : "gmail";
    const signature = signatures[email];
    const fields: Partial<MailboxRecord> = {
      imap: Option.getOrUndefined(settings(json(row.imap))),
      name: row.name ?? undefined,
      picture: row.picture ?? undefined,
      displayName: row.display_name ?? undefined,
      color: row.color ?? undefined,
      customPicture: row.custom_picture ?? undefined,
      aliasPictures: Option.getOrUndefined(pictures(json(row.alias_pictures))),
      ...(provider !== "gmail" && typeof signature === "string" && signature && { signature }),
      ...(provider === "imap" && {
        sendAs: Option.getOrUndefined(senders(sendAs[email])),
        aliasMailboxes: Option.getOrUndefined(aliases(aliasMailboxes[email])),
      }),
    };
    mutations.push({
      op: "mailbox.add",
      mailbox: {
        ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)),
        email,
        provider,
        addedAt: row.linked_at,
      },
    });
  }
  return mutations;
}

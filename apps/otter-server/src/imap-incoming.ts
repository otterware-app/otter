import * as Effect from "effect/Effect";
import { attempt } from "@otter/shared/effects";
import * as Deferred from "effect/Deferred";
import { connect } from "cloudflare:sockets";
import { connectImap, type ImapClient } from "@otter/extension-mail/imap";
import {
  credential,
  sameSettings,
  NotificationFailure,
  type Connection,
} from "./notification-connections.ts";
import type { Env } from "./env.ts";
import { type MailCursor, type CheckResult, type IncomingMessage } from "./incoming.ts";

async function tcp(host: string, port: number, options: { tls: boolean }) {
  let socket = connect(
    { hostname: host, port },
    { secureTransport: options.tls ? "on" : "starttls", allowHalfOpen: false },
  );
  await socket.opened;
  let reader = socket.readable.getReader();
  let writer = socket.writable.getWriter();
  return {
    read: async () => {
      const chunk = await reader.read();
      return chunk.done ? null : chunk.value;
    },
    write: async (data: Uint8Array) => {
      await writer.write(data);
    },
    startTls: async () => {
      reader.releaseLock();
      writer.releaseLock();
      socket = socket.startTls();
      await socket.opened;
      reader = socket.readable.getReader();
      writer = socket.writable.getWriter();
    },
    close: () => {
      void socket.close().catch(() => {});
    },
  };
}

function imapOptions(
  env: Env,
  settings: import("@otter/contracts/mail").ImapSettings,
  password: string,
) {
  const localTest =
    `${settings.imap.host}:${settings.imap.port}` === env.NOTIFICATION_IMAP_TEST_TARGET;
  return {
    ...settings.imap,
    security: localTest ? ("none" as const) : settings.imap.security,
    auth: { user: settings.username, pass: password },
    connect: localTest ? (host: string, port: number) => tcp(host, port, { tls: false }) : tcp,
    timeoutMs: 8000,
  };
}

async function savedMailbox(env: Env, row: Connection) {
  const saved = await credential(env, row);
  if (saved.provider !== "imap") throw new NotificationFailure(true);
  // Remote edits cannot redirect a saved password to a different server.
  const linked = await env.DB.prepare(
    "SELECT imap FROM linked_accounts WHERE user_id=? AND email=? AND provider='imap'",
  )
    .bind(row.user_id, row.email)
    .first<{ imap: string }>();
  if (!linked || !sameSettings(JSON.parse(linked.imap), saved.settings))
    throw new NotificationFailure(true, "connection_changed");
  return imapOptions(env, saved.settings, saved.password);
}

function asFailure(error: Error) {
  if (error instanceof NotificationFailure) return error;
  return new NotificationFailure("kind" in error && error.kind === "auth");
}

function inspect<A>(
  env: Env,
  row: Connection,
  timeoutMs: number,
  use: (client: ImapClient, signal: AbortSignal) => Promise<A>,
  signal?: AbortSignal,
) {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const options = yield* attempt(() => savedMailbox(env, row));
        const client = yield* Effect.acquireRelease(
          attempt((signal) => connectImap(options, signal)),
          (client) => Effect.sync(() => client.close()),
          { interruptible: true },
        );
        return yield* attempt((signal) => use(client, signal)).pipe(Effect.timeout(timeoutMs));
      }),
    ).pipe(Effect.mapError(asFailure), Effect.withSpan("Notifications.IMAP")),
    { signal },
  );
}

const waitForArrival = Effect.fn("IMAP.waitForArrival")(function* (client: ImapClient) {
  const changed = yield* Deferred.make<void>();
  yield* Effect.acquireUseRelease(
    attempt(() =>
      client.idle((update) => {
        if (update.type === "exists") Deferred.doneUnsafe(changed, Effect.void);
      }),
    ),
    (idle) =>
      Effect.raceFirst(
        Deferred.await(changed),
        attempt(() => idle.done),
      ).pipe(Effect.timeoutOption(20_000)),
    (idle) => Effect.promise(() => idle.stop()),
  );
});

export async function imapCheck(
  env: Env,
  row: Connection,
  previous: MailCursor | undefined,
  all: boolean,
  listen: boolean,
  shutdown?: AbortSignal,
): Promise<CheckResult> {
  return inspect(
    env,
    row,
    listen ? 35_000 : 15_000,
    async (client, signal) => {
      const cursor: MailCursor =
        previous?.provider === "imap"
          ? structuredClone(previous)
          : { provider: "imap", folders: {} };
      const messages: IncomingMessage[] = [];
      const listed = await client.list();
      const excluded = listed.filter(
        (folder) =>
          ["\\Sent", "\\Drafts", "\\Junk", "\\Trash"].includes(folder.specialUse ?? "") ||
          /^(sent|sent items|sent messages|sent mail|drafts?|junk|junk e-mail|junk email|spam|trash|deleted items|deleted messages|bin|bulk mail)$/i.test(
            folder.path.split(folder.delimiter ?? "/").at(-1) ?? "",
          ),
      );
      const eligible = listed.filter(
        (folder) =>
          folder.selectable &&
          !["\\All", "\\Flagged"].includes(folder.specialUse ?? "") &&
          !excluded.some(
            (blocked) =>
              folder.path === blocked.path ||
              folder.path.startsWith(blocked.path + (blocked.delimiter ?? "/")),
          ),
      );
      if (
        listed.some((f) => f.path.toUpperCase() === "INBOX") &&
        !eligible.some((f) => f.path.toUpperCase() === "INBOX")
      )
        eligible.unshift(listed.find((f) => f.path.toUpperCase() === "INBOX")!);
      const inbox = eligible.find((folder) => folder.path.toUpperCase() === "INBOX");
      const others = all ? eligible.filter((folder) => folder !== inbox) : [];
      const offset = (cursor.folderOffset ?? 0) % Math.max(1, others.length);
      const folders = [
        ...(inbox ? [inbox] : []),
        ...[...others.slice(offset), ...others.slice(0, offset)].slice(0, 49),
      ];
      cursor.folderOffset = (offset + 49) % Math.max(1, others.length);
      const seen = new Set(cursor.seen ?? []);
      async function check(path: string) {
        const selected = await client.select(path, { readOnly: true });
        const baseline = cursor.folders?.[path];
        const next = selected.uidNext ?? (await client.status(path)).uidNext;
        if (next === null) throw new NotificationFailure(false);
        if (baseline?.uidValidity === selected.uidValidity && next > baseline.uidNext) {
          const found = await client.fetch(`${baseline.uidNext}:*`, {
            flags: true,
            internalDate: true,
            headers: ["Message-ID"],
          });
          for (const message of found.slice(-100)) {
            const reference = message.headers?.["message-id"]?.trim();
            const digest = reference
              ? new Uint8Array(
                  await crypto.subtle.digest("SHA-256", new TextEncoder().encode(reference)),
                )
              : undefined;
            const fingerprint = digest
              ? Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")
              : undefined;
            if (fingerprint && seen.has(fingerprint)) continue;
            if (fingerprint) seen.add(fingerprint);
            if (
              message.uid < baseline.uidNext ||
              message.flags?.some((f) =>
                ["\\seen", "\\deleted", "\\draft"].includes(f.toLowerCase()),
              )
            )
              continue;
            if (
              !message.internalDate ||
              message.internalDate.getTime() < Math.floor(baseline.checkedAt / 1000) * 1000
            )
              continue;
            messages.push({
              messageId: String(message.uid),
              inbox: path.toUpperCase() === "INBOX",
              folder: path,
              uidValidity: selected.uidValidity,
            });
          }
        }
        cursor.folders ??= {};
        cursor.folders[path] = {
          uidValidity: selected.uidValidity,
          uidNext: next,
          checkedAt: Date.now(),
        };
      }
      for (const folder of folders) await check(folder.path);
      if (
        listen &&
        client.capabilities.has("IDLE") &&
        folders.some((f) => f.path.toUpperCase() === "INBOX")
      ) {
        await client.select("INBOX", { readOnly: true });
        await Effect.runPromise(waitForArrival(client), { signal });
        await check("INBOX");
      }
      cursor.seen = [...seen].slice(-500);
      return { cursor, messages };
    },
    shutdown,
  );
}

export async function imapEligible(
  env: Env,
  row: Connection,
  message: IncomingMessage,
  mode: "inbox" | "all",
): Promise<boolean> {
  const { folder, uidValidity } = message;
  if (!folder || !uidValidity || !/^\d+$/.test(message.messageId)) return false;
  if (mode === "inbox" && folder.toUpperCase() !== "INBOX") return false;
  return inspect(env, row, 15_000, async (client) => {
    if ((await client.select(folder, { readOnly: true })).uidValidity !== message.uidValidity)
      return false;
    const current = (await client.fetch(message.messageId, { flags: true })).find(
      (m) => String(m.uid) === message.messageId,
    );
    return Boolean(
      current &&
      !current.flags?.some((flag) =>
        ["\\seen", "\\deleted", "\\draft"].includes(flag.toLowerCase()),
      ),
    );
  }).catch((error: unknown) => {
    if (error instanceof NotificationFailure && error.reason === "connection_changed") return false;
    throw error;
  });
}

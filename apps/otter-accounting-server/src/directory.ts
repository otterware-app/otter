/**
 * The directory beside the ledgers (D1): who has an Accounting session, which workspaces exist
 * and who may reach each as what. It holds no line of any ledger.
 */

import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import { recordKey } from "@otter/contracts/formats";
import type { Actor, Workspace, WorkspaceKind, WorkspaceRole } from "@otter/contracts/accounting";
import type { StoredBankApplication } from "@otter/ledger";

const readConsent = S.decodeUnknownOption(S.Record(recordKey, S.Unknown));
export const MAX_WORKSPACES = 20;
/** How long a session answers before the app asks the relay again: how long a signed-out Otter session still reaches Accounting. */
export const SESSION_MS = 60 * 60_000;

type WorkspaceRow = {
  id: string;
  name: string;
  kind: WorkspaceKind;
  currency: string;
  created_at: number;
  role: WorkspaceRole;
};

const toWorkspace = (row: WorkspaceRow): Workspace => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  currency: row.currency,
  role: row.role,
  createdAt: new Date(row.created_at).toISOString(),
});

const sha256 = Effect.fnUntraced(function* (text: string) {
  const digest = yield* attempt(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
  );
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
});

/** A session for the Otter account `user`, until `until` at the latest. Only its hash is kept. */
export const startSession = Effect.fnUntraced(function* (
  db: D1Database,
  user: Actor & { email: string },
  until: number,
) {
  const now = Date.now();
  const token = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const expiresAt = Math.min(until, now + SESSION_MS);
  const hash = yield* sha256(token);
  yield* attempt(() =>
    db.batch([
      db
        .prepare(
          `INSERT INTO user (id, email, name, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET email = excluded.email, name = excluded.name`,
        )
        .bind(user.id, user.email, user.name, now),
      db.prepare("DELETE FROM session WHERE user_id = ? AND expires_at < ?").bind(user.id, now),
      db
        .prepare("INSERT INTO session (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
        .bind(hash, user.id, expiresAt),
    ]),
  );
  return { token, expiresAt };
});

export const sessionActor = Effect.fnUntraced(function* (db: D1Database, token: string) {
  const hash = yield* sha256(token);
  return yield* attempt(() =>
    db
      .prepare(
        `SELECT u.id, u.name FROM session s JOIN user u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .bind(hash, Date.now())
      .first<Actor>(),
  );
});

const MINE = `SELECT w.*, m.role FROM workspace w JOIN member m ON m.workspace_id = w.id WHERE m.user_id = ?`;

/** The user's workspaces. Someone new starts with a Personal one. */
export const workspaces = Effect.fnUntraced(function* (db: D1Database, userId: string) {
  const list = attempt(() =>
    db.prepare(`${MINE} ORDER BY w.created_at`).bind(userId).all<WorkspaceRow>(),
  ).pipe(Effect.map((answer) => answer.results));
  let rows = yield* list;
  if (!rows.length) {
    const id = crypto.randomUUID();
    const now = Date.now();
    // Both only when they still have none: asked twice at once, one Personal is made.
    yield* attempt(() =>
      db.batch([
        db
          .prepare(
            `INSERT INTO workspace (id, name, kind, currency, created_at)
           SELECT ?, 'Personal', 'personal', 'EUR', ?
           WHERE NOT EXISTS (SELECT 1 FROM member WHERE user_id = ?)`,
          )
          .bind(id, now, userId),
        db
          .prepare(
            `INSERT INTO member (workspace_id, user_id, role, created_at)
           SELECT ?, ?, 'owner', ? WHERE EXISTS (SELECT 1 FROM workspace WHERE id = ?)`,
          )
          .bind(id, userId, now, id),
      ]),
    );
    rows = yield* list;
  }
  return rows.map(toWorkspace);
});

export const workspace = Effect.fnUntraced(function* (db: D1Database, userId: string, id: string) {
  const row = yield* attempt(() =>
    db.prepare(`${MINE} AND w.id = ?`).bind(userId, id).first<WorkspaceRow>(),
  );
  return row && toWorkspace(row);
});

export const createWorkspace = Effect.fnUntraced(function* (
  db: D1Database,
  userId: string,
  input: { name: string; kind: WorkspaceKind; currency: string },
) {
  const id = crypto.randomUUID();
  const now = Date.now();
  yield* attempt(() =>
    db.batch([
      db
        .prepare(
          `INSERT INTO workspace (id, name, kind, currency, created_at)
         SELECT ?, ?, ?, ?, ?
         WHERE (SELECT COUNT(*) FROM member WHERE user_id = ? AND role = 'owner') < ?`,
        )
        .bind(id, input.name, input.kind, input.currency, now, userId, MAX_WORKSPACES),
      db
        .prepare(
          `INSERT INTO member (workspace_id, user_id, role, created_at)
         SELECT ?, ?, 'owner', ? WHERE EXISTS (SELECT 1 FROM workspace WHERE id = ?)`,
        )
        .bind(id, userId, now, id),
    ]),
  );
  return yield* workspace(db, userId, id);
});

/** A consent being given at a bank: what the user asked for, until the bank sends them back. */
export type Consent = { workspaceId: string; actor: Actor; request: unknown };
const CONSENT_MS = 30 * 60_000;

export const keepConsent = Effect.fnUntraced(function* (
  db: D1Database,
  state: string,
  consent: Consent,
) {
  const now = Date.now();
  yield* attempt(() =>
    db.batch([
      db.prepare("DELETE FROM consent WHERE expires_at < ?").bind(now),
      db
        .prepare(
          "INSERT INTO consent (state, workspace_id, user_id, request, expires_at) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(
          state,
          consent.workspaceId,
          consent.actor.id,
          JSON.stringify(consent.request),
          now + CONSENT_MS,
        ),
    ]),
  );
});

/** The consent a bank's `state` names, once: it can't be completed twice. */
export const takeConsent = Effect.fnUntraced(function* (db: D1Database, state: string) {
  const row = yield* attempt(() =>
    db
      .prepare(
        `DELETE FROM consent WHERE state = ? AND expires_at > ?
       RETURNING workspace_id, user_id, request, (SELECT name FROM user WHERE id = user_id) AS user_name`,
      )
      .bind(state, Date.now())
      .first<{ workspace_id: string; user_id: string; request: string; user_name: string }>(),
  );
  return (
    row && {
      workspaceId: row.workspace_id,
      actor: { id: row.user_id, name: row.user_name },
      request: yield* evaluate(
        () => Option.getOrUndefined(readConsent(JSON.parse(row.request))) ?? {},
      ),
    }
  );
});

type ApplicationRow = { user_id: string; app_id: string; sealed_key: string };
const toApplication = (row: ApplicationRow | null): StoredBankApplication | null =>
  row && { appId: row.app_id, sealedKey: row.sealed_key, owner: row.user_id };

/** The account's own Enable Banking application: one, for every workspace it owns. */
export const bankApplication = Effect.fnUntraced(function* (db: D1Database, userId: string) {
  return toApplication(
    yield* attempt(() =>
      db
        .prepare("SELECT user_id, app_id, sealed_key FROM bank_application WHERE user_id = ?")
        .bind(userId)
        .first<ApplicationRow>(),
    ),
  );
});

/** The application a workspace's banks are reached through: its owner's. */
export const ownerApplication = Effect.fnUntraced(function* (db: D1Database, workspaceId: string) {
  return toApplication(
    yield* attempt(() =>
      db
        .prepare(
          `SELECT b.user_id, b.app_id, b.sealed_key FROM member m
         JOIN bank_application b ON b.user_id = m.user_id
         WHERE m.workspace_id = ? AND m.role = 'owner'`,
        )
        .bind(workspaceId)
        .first<ApplicationRow>(),
    ),
  );
});

export const setBankApplication = Effect.fnUntraced(function* (
  db: D1Database,
  application: StoredBankApplication,
) {
  yield* attempt(() =>
    db
      .prepare(
        `INSERT INTO bank_application (user_id, app_id, sealed_key, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET app_id = excluded.app_id, sealed_key = excluded.sealed_key`,
      )
      .bind(application.owner, application.appId, application.sealedKey, Date.now())
      .run(),
  );
});

export const removeBankApplication = Effect.fnUntraced(function* (db: D1Database, userId: string) {
  yield* attempt(() =>
    db.prepare("DELETE FROM bank_application WHERE user_id = ?").bind(userId).run(),
  );
});

/** The workspaces an account owns that have bank connections. */
export const ownedWithFeeds = Effect.fnUntraced(function* (db: D1Database, userId: string) {
  const { results } = yield* attempt(() =>
    db
      .prepare(
        `SELECT w.id FROM workspace w JOIN member m ON m.workspace_id = w.id
       WHERE m.user_id = ? AND m.role = 'owner' AND w.feeds = 1`,
      )
      .bind(userId)
      .all<{ id: string }>(),
  );
  return results.map((row) => row.id);
});

/** Whether the workspace has bank connections: what the schedule syncs. */
export const setFeeds = Effect.fnUntraced(function* (db: D1Database, id: string, has: boolean) {
  yield* attempt(() =>
    db
      .prepare("UPDATE workspace SET feeds = ? WHERE id = ?")
      .bind(has ? 1 : 0, id)
      .run(),
  );
});

export const workspacesWithFeeds = Effect.fnUntraced(function* (db: D1Database) {
  const { results } = yield* attempt(() =>
    db.prepare("SELECT id FROM workspace WHERE feeds = 1").all<{ id: string }>(),
  );
  return results.map((row) => row.id);
});

export const renameWorkspace = Effect.fnUntraced(function* (
  db: D1Database,
  id: string,
  name: string,
) {
  yield* attempt(() =>
    db.prepare("UPDATE workspace SET name = ? WHERE id = ?").bind(name, id).run(),
  );
});

export const deleteWorkspace = Effect.fnUntraced(function* (db: D1Database, id: string) {
  yield* attempt(() =>
    db.batch([
      db.prepare("DELETE FROM member WHERE workspace_id = ?").bind(id),
      db.prepare("DELETE FROM workspace WHERE id = ?").bind(id),
    ]),
  );
});

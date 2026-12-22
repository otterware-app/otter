/**
 * The directory beside the ledgers (D1): who has an Accounting session, which workspaces exist
 * and who may reach each as what. It holds no line of any ledger.
 */

import { D1Client } from "@effect/sql-d1/D1Client";
import { actorSchema, workspaceKindSchema, workspaceRoleSchema } from "@otter/contracts/accounting";
import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import * as Option from "effect/Option";

import { recordKey } from "@otter/contracts/formats";
import type { Actor, Workspace, WorkspaceKind } from "@otter/contracts/accounting";
import type { StoredBankApplication } from "@otter/ledger";

const readActors = S.decodeUnknownSync(S.Array(actorSchema));
const readIdRows = S.decodeUnknownSync(S.Array(S.Struct({ id: S.String })));
const readConsentRows = S.decodeUnknownSync(
  S.Array(
    S.Struct({
      workspace_id: S.String,
      user_id: S.String,
      user_name: S.String,
      request: S.fromJsonString(
        S.Record(recordKey, S.Json).pipe(S.catchDecoding(() => Effect.succeed(Option.some({})))),
      ),
    }),
  ),
);
export const MAX_WORKSPACES = 20;
/** How long a session answers before the app asks the relay again: how long a signed-out Otter session still reaches Accounting. */
export const SESSION_MS = 60 * 60_000;

const workspaceRow = S.Struct({
  id: S.String,
  name: S.String,
  kind: workspaceKindSchema,
  currency: S.String,
  created_at: S.Int,
  role: workspaceRoleSchema,
});
type WorkspaceRow = typeof workspaceRow.Type;
const readWorkspaceRows = S.decodeUnknownSync(S.Array(workspaceRow));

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
  user: Actor & { email: string },
  until: number,
) {
  const sql = yield* D1Client;
  const now = Date.now();
  const token = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const expiresAt = Math.min(until, now + SESSION_MS);
  const hash = yield* sha256(token);
  yield* sql.batch([
    sql`INSERT INTO user (id, email, name, created_at) VALUES (${user.id}, ${user.email}, ${user.name}, ${now})
         ON CONFLICT (id) DO UPDATE SET email = excluded.email, name = excluded.name`,
    sql`DELETE FROM session WHERE user_id = ${user.id} AND expires_at < ${now}`,
    sql`INSERT INTO session (token_hash, user_id, expires_at) VALUES (${hash}, ${user.id}, ${expiresAt})`,
  ]);
  return { token, expiresAt };
});

export const sessionActor = Effect.fnUntraced(function* (token: string) {
  const sql = yield* D1Client;
  const hash = yield* sha256(token);
  return (
    readActors(
      yield* sql`SELECT u.id, u.name FROM session s JOIN user u ON u.id = s.user_id
       WHERE s.token_hash = ${hash} AND s.expires_at > ${Date.now()}`,
    )[0] ?? null
  );
});

/** The user's workspaces. Someone new starts with a Personal one. */
export const workspaces = Effect.fnUntraced(function* (userId: string) {
  const sql = yield* D1Client;
  const list =
    sql`SELECT w.*, m.role FROM workspace w JOIN member m ON m.workspace_id = w.id WHERE m.user_id = ${userId} ORDER BY w.created_at`.pipe(
      Effect.map(readWorkspaceRows),
    );
  let rows = yield* list;
  if (!rows.length) {
    const id = crypto.randomUUID();
    const now = Date.now();
    // Both only when they still have none: asked twice at once, one Personal is made.
    yield* sql.batch([
      sql`INSERT INTO workspace (id, name, kind, currency, created_at)
           SELECT ${id}, 'Personal', 'personal', 'EUR', ${now}
           WHERE NOT EXISTS (SELECT 1 FROM member WHERE user_id = ${userId})`,
      sql`INSERT INTO member (workspace_id, user_id, role, created_at)
           SELECT ${id}, ${userId}, 'owner', ${now} WHERE EXISTS (SELECT 1 FROM workspace WHERE id = ${id})`,
    ]);
    rows = yield* list;
  }
  return rows.map(toWorkspace);
});

export const workspace = Effect.fnUntraced(function* (userId: string, id: string) {
  const sql = yield* D1Client;
  const row =
    readWorkspaceRows(
      yield* sql`SELECT w.*, m.role FROM workspace w JOIN member m ON m.workspace_id = w.id WHERE m.user_id = ${userId} AND w.id = ${id}`,
    )[0] ?? null;
  return row && toWorkspace(row);
});

export const createWorkspace = Effect.fnUntraced(function* (
  userId: string,
  input: { name: string; kind: WorkspaceKind; currency: string },
) {
  const sql = yield* D1Client;
  const id = crypto.randomUUID();
  const now = Date.now();
  yield* sql.batch([
    sql`INSERT INTO workspace (id, name, kind, currency, created_at)
         SELECT ${id}, ${input.name}, ${input.kind}, ${input.currency}, ${now}
         WHERE (SELECT COUNT(*) FROM member WHERE user_id = ${userId} AND role = 'owner') < ${MAX_WORKSPACES}`,
    sql`INSERT INTO member (workspace_id, user_id, role, created_at)
         SELECT ${id}, ${userId}, 'owner', ${now} WHERE EXISTS (SELECT 1 FROM workspace WHERE id = ${id})`,
  ]);
  return yield* workspace(userId, id);
});

/** A consent being given at a bank: what the user asked for, until the bank sends them back. */
export type Consent = { workspaceId: string; actor: Actor; request: unknown };
const CONSENT_MS = 30 * 60_000;

export const keepConsent = Effect.fnUntraced(function* (state: string, consent: Consent) {
  const sql = yield* D1Client;
  const now = Date.now();
  yield* sql.batch([
    sql`DELETE FROM consent WHERE expires_at < ${now}`,
    sql`INSERT INTO consent (state, workspace_id, user_id, request, expires_at) VALUES (${state}, ${consent.workspaceId}, ${consent.actor.id}, ${JSON.stringify(consent.request)}, ${now + CONSENT_MS})`,
  ]);
});

/** The consent a bank's `state` names, once: it can't be completed twice. */
export const takeConsent = Effect.fnUntraced(function* (state: string) {
  const sql = yield* D1Client;
  const row =
    readConsentRows(
      yield* sql`DELETE FROM consent WHERE state = ${state} AND expires_at > ${Date.now()}
       RETURNING workspace_id, user_id, request, (SELECT name FROM user WHERE id = user_id) AS user_name`,
    )[0] ?? null;
  return (
    row && {
      workspaceId: row.workspace_id,
      actor: { id: row.user_id, name: row.user_name },
      request: row.request,
    }
  );
});

const applicationRow = S.Struct({ user_id: S.String, app_id: S.String, sealed_key: S.String });
type ApplicationRow = typeof applicationRow.Type;
const readApplicationRows = S.decodeUnknownSync(S.Array(applicationRow));
const toApplication = (row: ApplicationRow | null): StoredBankApplication | null =>
  row && { appId: row.app_id, sealedKey: row.sealed_key, owner: row.user_id };

/** The account's own Enable Banking application: one, for every workspace it owns. */
export const bankApplication = Effect.fnUntraced(function* (userId: string) {
  const sql = yield* D1Client;
  return toApplication(
    readApplicationRows(
      yield* sql`SELECT user_id, app_id, sealed_key FROM bank_application WHERE user_id = ${userId}`,
    )[0] ?? null,
  );
});

/** The application a workspace's banks are reached through: its owner's. */
export const ownerApplication = Effect.fnUntraced(function* (workspaceId: string) {
  const sql = yield* D1Client;
  return toApplication(
    readApplicationRows(
      yield* sql`SELECT b.user_id, b.app_id, b.sealed_key FROM member m
         JOIN bank_application b ON b.user_id = m.user_id
         WHERE m.workspace_id = ${workspaceId} AND m.role = 'owner'`,
    )[0] ?? null,
  );
});

export const setBankApplication = Effect.fnUntraced(function* (application: StoredBankApplication) {
  const sql = yield* D1Client;
  yield* sql`INSERT INTO bank_application (user_id, app_id, sealed_key, created_at) VALUES (${application.owner}, ${application.appId}, ${application.sealedKey}, ${Date.now()})
       ON CONFLICT (user_id) DO UPDATE SET app_id = excluded.app_id, sealed_key = excluded.sealed_key`;
});

export const removeBankApplication = Effect.fnUntraced(function* (userId: string) {
  const sql = yield* D1Client;
  yield* sql`DELETE FROM bank_application WHERE user_id = ${userId}`;
});

/** The workspaces an account owns that have bank connections. */
export const ownedWithFeeds = Effect.fnUntraced(function* (userId: string) {
  const sql = yield* D1Client;
  const results = yield* sql`SELECT w.id FROM workspace w JOIN member m ON m.workspace_id = w.id
       WHERE m.user_id = ${userId} AND m.role = 'owner' AND w.feeds = 1`.pipe(
    Effect.map(readIdRows),
  );
  return results.map((row) => row.id);
});

/** Whether the workspace has bank connections: what the schedule syncs. */
export const setFeeds = Effect.fnUntraced(function* (id: string, has: boolean) {
  const sql = yield* D1Client;
  yield* sql`UPDATE workspace SET feeds = ${has ? 1 : 0} WHERE id = ${id}`;
});

export const workspacesWithFeeds = Effect.fnUntraced(function* () {
  const sql = yield* D1Client;
  const results = yield* sql`SELECT id FROM workspace WHERE feeds = 1`.pipe(Effect.map(readIdRows));
  return results.map((row) => row.id);
});

export const renameWorkspace = Effect.fnUntraced(function* (id: string, name: string) {
  const sql = yield* D1Client;
  yield* sql`UPDATE workspace SET name = ${name} WHERE id = ${id}`;
});

export const deleteWorkspace = Effect.fnUntraced(function* (id: string) {
  const sql = yield* D1Client;
  yield* sql.batch([
    sql`DELETE FROM member WHERE workspace_id = ${id}`,
    sql`DELETE FROM workspace WHERE id = ${id}`,
  ]);
});

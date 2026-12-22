import { readableItems } from "@otter/shared/schema";
import { Refused } from "./route-input.ts";
import { D1Client } from "@effect/sql-d1/D1Client";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";

import type { PutPushDeviceRequest } from "@otter/contracts/relay";
import type { Env } from "./env.ts";

const deviceRow = S.Struct({
  session_id: S.String,
  user_id: S.String,
  updated_at: S.Number,
  token: S.String,
  topic: S.String,
  environment: S.Literals(["production", "sandbox"]),
  mode: S.Literals(["off", "inbox", "all"]),
  notification_mode: S.Literals(["inbox", "all"]),
});
const agentDeviceRow = S.Struct({
  ...deviceRow.fields,
  agent_notification_mode: S.Literals(["needs-you", "all"]),
});
export type PushDevice = typeof deviceRow.Type;
export type AgentPushDevice = typeof agentDeviceRow.Type;
const readDevices = S.decodeUnknownEffect(readableItems(deviceRow));
const readAgentDevices = S.decodeUnknownEffect(readableItems(agentDeviceRow));

export const register = Effect.fnUntraced(function* (
  env: Env,
  session: { id: string; user: { id: string }; expiresAt: number; createdAt: number },
  input: PutPushDeviceRequest,
): Effect.fn.Return<void, Error | Refused, D1Client> {
  const topic =
    input.environment === "sandbox" ? env.APNS_SANDBOX_TOPIC : env.APNS_PRODUCTION_TOPIC;
  const agents =
    input.environment === "sandbox"
      ? env.APNS_AGENTS_SANDBOX_TOPIC
      : env.APNS_AGENTS_PRODUCTION_TOPIC;
  const forAgents = Boolean(agents) && input.topic === agents;
  if (!forAgents && (!topic || input.topic !== topic))
    return yield* new Refused({ status: 400, message: "Unsupported push topic/environment." });
  if (forAgents && input.mailboxes.length > 0)
    return yield* new Refused({
      status: 400,
      message: "Otter Agents has no mailboxes to push for.",
    });
  const userId = session.user.id;
  const mailboxes = [...new Set(input.mailboxes)];
  const sql = yield* D1Client;
  for (const email of mailboxes) {
    const [linked] =
      yield* sql`SELECT 1 FROM linked_accounts WHERE user_id = ${userId} AND email = ${email}`;
    if (!linked)
      return yield* new Refused({ status: 403, message: "Push requires a linked mailbox." });
  }
  const now = Date.now();
  const allowed = sql`NOT EXISTS (SELECT 1 FROM push_revocations WHERE user_id=${userId} AND (session_id=${session.id} OR (session_id='' AND revoked_at>=${session.createdAt})))`;
  const [, registered] = yield* sql.batch([
    sql`DELETE FROM push_devices WHERE token = ${input.token} AND topic = ${input.topic} AND environment = ${input.environment} AND session_id != ${session.id} AND ${allowed}`,
    sql`INSERT INTO push_devices (session_id, user_id, token, topic, environment, mode, expires_at, updated_at)
 SELECT ${session.id}, ${userId}, ${input.token}, ${input.topic}, ${input.environment}, ${input.mode}, ${session.expiresAt}, ${now} WHERE ${allowed} ON CONFLICT(session_id) DO UPDATE SET
 user_id=excluded.user_id, token=excluded.token, topic=excluded.topic, environment=excluded.environment,
 mode=excluded.mode, expires_at=excluded.expires_at, updated_at=excluded.updated_at RETURNING 1`,
    sql`DELETE FROM push_mailboxes WHERE session_id = ${session.id}`,
    ...mailboxes.map(
      (email) => sql`INSERT INTO push_mailboxes (session_id,user_id,email)
 SELECT ${session.id},user_id,email FROM linked_accounts WHERE user_id=${userId} AND email=${email}
 AND EXISTS (SELECT 1 FROM push_devices WHERE session_id=${session.id})`,
    ),
  ]);
  if (!registered.length) return yield* new Refused({ status: 401, message: "Session revoked." });
});

export const remove = Effect.fnUntraced(function* (
  userId: string,
  sessionId?: string,
  revoked = false,
): Effect.fn.Return<void, Error, D1Client> {
  const sql = yield* D1Client;
  const remove = sql`DELETE FROM push_devices WHERE user_id=${userId}`;
  const statements = [sessionId ? sql`${remove} AND session_id=${sessionId}` : remove];
  if (revoked)
    statements.unshift(sql`INSERT INTO push_revocations (user_id, session_id, revoked_at)
 SELECT id, ${sessionId ?? ""}, ${Date.now()} FROM user WHERE id=${userId} ON CONFLICT(user_id, session_id) DO UPDATE SET revoked_at=excluded.revoked_at`);
  yield* sql.batch(statements);
});

/**
 * The account's notification settings (its store's `settings:notificationsMode` and
 * `settings:agentNotificationsMode`, UserHub's `notificationModes`): a device's own mode
 * goes no further than the account's.
 */
export type NotificationModes = { mail?: string; agents?: string };

/** Rechecked before every submission/retry, with the account's modes as they are then. */
export const devices = Effect.fnUntraced(function* (
  userId: string,
  email: string,
  modes: NotificationModes,
): Effect.fn.Return<PushDevice[], Error, D1Client> {
  if (modes.mail === "off") return [];
  const sql = yield* D1Client;
  yield* sql`DELETE FROM push_devices WHERE user_id=${userId} AND expires_at <= ${Date.now()}`;
  return yield* readDevices(
    yield* sql`SELECT d.*, CASE WHEN d.mode='inbox' OR ${modes.mail ?? null}='inbox'
 THEN 'inbox' ELSE 'all' END AS notification_mode FROM push_devices d
 JOIN push_mailboxes m ON m.session_id=d.session_id AND m.user_id=d.user_id
 JOIN linked_accounts a ON a.user_id=m.user_id AND a.email=m.email
 WHERE d.user_id=${userId} AND m.email=${email} AND d.mode!='off'`,
  );
});

/** The account's Otter Agents iPhones with notifications on: they hear what agents ask and send. */
export const agentDevices = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  modes: NotificationModes,
): Effect.fn.Return<AgentPushDevice[], Error, D1Client> {
  if (modes.agents === "off") return [];
  const topics = [env.APNS_AGENTS_SANDBOX_TOPIC, env.APNS_AGENTS_PRODUCTION_TOPIC].filter(
    (topic): topic is string => Boolean(topic),
  );
  if (topics.length === 0) return [];
  const sql = yield* D1Client;
  yield* sql`DELETE FROM push_devices WHERE user_id=${userId} AND expires_at <= ${Date.now()}`;
  return yield* readAgentDevices(
    yield* sql`SELECT d.*, 'all' AS notification_mode,
 CASE WHEN ${modes.agents ?? null}='needs-you' THEN 'needs-you' ELSE 'all' END AS agent_notification_mode
 FROM push_devices d WHERE d.user_id=${userId} AND d.mode!='off' AND d.topic IN ${sql.in(topics)}`,
  );
});

/** Don't delete a freshly rotated/re-registered token because an older send failed. */
export const invalidate = Effect.fnUntraced(function* (
  device: PushDevice,
): Effect.fn.Return<void, Error, D1Client> {
  const sql = yield* D1Client;
  yield* sql`DELETE FROM push_devices WHERE session_id=${device.session_id} AND token=${device.token} AND updated_at=${device.updated_at}`;
});

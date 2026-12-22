import { Refused } from "./route-input.ts";
import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";

import type { PutPushDeviceRequest } from "@otter/contracts/relay";
import type { Env } from "./env.ts";

export type PushDevice = PutPushDeviceRequest & {
  session_id: string;
  user_id: string;
  updated_at: number;
  notification_mode: "inbox" | "all";
};

export type AgentPushDevice = PushDevice & {
  agent_notification_mode: "needs-you" | "all";
};

export const register = Effect.fnUntraced(function* (
  env: Env,
  session: { id: string; user: { id: string }; expiresAt: number; createdAt: number },
  input: PutPushDeviceRequest,
): Effect.fn.Return<void, Error | Refused> {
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
  for (const email of mailboxes) {
    const linked = yield* attempt(() =>
      env.DB.prepare("SELECT 1 FROM linked_accounts WHERE user_id = ? AND email = ?")
        .bind(userId, email)
        .first(),
    );
    if (!linked)
      return yield* new Refused({ status: 403, message: "Push requires a linked mailbox." });
  }
  const now = Date.now();
  const allowed =
    "NOT EXISTS (SELECT 1 FROM push_revocations WHERE user_id=? AND (session_id=? OR (session_id='' AND revoked_at>=?)))";
  const results = yield* attempt(() =>
    env.DB.batch([
      env.DB.prepare(
        `DELETE FROM push_devices WHERE token = ? AND topic = ? AND environment = ? AND session_id != ? AND ${allowed}`,
      ).bind(
        input.token,
        input.topic,
        input.environment,
        session.id,
        userId,
        session.id,
        session.createdAt,
      ),
      env.DB.prepare(`INSERT INTO push_devices (session_id, user_id, token, topic, environment, mode, expires_at, updated_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${allowed} ON CONFLICT(session_id) DO UPDATE SET
      user_id=excluded.user_id, token=excluded.token, topic=excluded.topic, environment=excluded.environment,
      mode=excluded.mode, expires_at=excluded.expires_at, updated_at=excluded.updated_at`).bind(
        session.id,
        userId,
        input.token,
        input.topic,
        input.environment,
        input.mode,
        session.expiresAt,
        now,
        userId,
        session.id,
        session.createdAt,
      ),
      env.DB.prepare("DELETE FROM push_mailboxes WHERE session_id = ?").bind(session.id),
      ...mailboxes.map((email) =>
        env.DB.prepare(`INSERT INTO push_mailboxes (session_id, user_id, email)
      SELECT ?, user_id, email FROM linked_accounts WHERE user_id = ? AND email = ?
      AND EXISTS (SELECT 1 FROM push_devices WHERE session_id=?)`).bind(
          session.id,
          userId,
          email,
          session.id,
        ),
      ),
    ]),
  );
  if (!results[1]!.meta.changes)
    return yield* new Refused({ status: 401, message: "Session revoked." });
});

export const remove = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  sessionId?: string,
  revoked = false,
): Effect.fn.Return<void, Error> {
  const statements: D1PreparedStatement[] = [];
  if (revoked)
    statements.push(
      env.DB.prepare(`INSERT INTO push_revocations (user_id, session_id, revoked_at)
    SELECT id, ?, ? FROM user WHERE id=? ON CONFLICT(user_id, session_id) DO UPDATE SET revoked_at=excluded.revoked_at`).bind(
        sessionId ?? "",
        Date.now(),
        userId,
      ),
    );
  statements.push(
    env.DB.prepare(
      `DELETE FROM push_devices WHERE user_id = ?${sessionId ? " AND session_id = ?" : ""}`,
    ).bind(...(sessionId ? [userId, sessionId] : [userId])),
  );
  yield* attempt(() => env.DB.batch(statements));
});

/**
 * The account's notification settings (its store's `settings:notificationsMode` and
 * `settings:agentNotificationsMode`, UserHub's `notificationModes`): a device's own mode
 * goes no further than the account's.
 */
export type NotificationModes = { mail?: string; agents?: string };

/** Rechecked before every submission/retry, with the account's modes as they are then. */
export const devices = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  email: string,
  modes: NotificationModes,
): Effect.fn.Return<PushDevice[], Error> {
  if (modes.mail === "off") return [];
  yield* attempt(() =>
    env.DB.prepare("DELETE FROM push_devices WHERE user_id=? AND expires_at <= ?")
      .bind(userId, Date.now())
      .run(),
  );
  const { results } = yield* attempt(() =>
    env.DB.prepare(`SELECT d.*,
    CASE WHEN d.mode='inbox' OR ?='inbox'
    THEN 'inbox' ELSE 'all' END AS notification_mode FROM push_devices d
    JOIN push_mailboxes m ON m.session_id=d.session_id AND m.user_id=d.user_id
    JOIN linked_accounts a ON a.user_id=m.user_id AND a.email=m.email
    WHERE d.user_id=? AND m.email=? AND d.mode!='off'`)
      .bind(modes.mail ?? null, userId, email)
      .all<PushDevice>(),
  );
  return results;
});

/** The account's Otter Agents iPhones with notifications on: they hear what agents ask and send. */
export const agentDevices = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  modes: NotificationModes,
): Effect.fn.Return<AgentPushDevice[], Error> {
  if (modes.agents === "off") return [];
  const topics = [env.APNS_AGENTS_SANDBOX_TOPIC, env.APNS_AGENTS_PRODUCTION_TOPIC].filter(
    (topic): topic is string => Boolean(topic),
  );
  if (topics.length === 0) return [];
  yield* attempt(() =>
    env.DB.prepare("DELETE FROM push_devices WHERE user_id=? AND expires_at <= ?")
      .bind(userId, Date.now())
      .run(),
  );
  const { results } = yield* attempt(() =>
    env.DB.prepare(
      `SELECT d.*, 'all' AS notification_mode,
      CASE WHEN ?='needs-you' THEN 'needs-you' ELSE 'all' END AS agent_notification_mode
    FROM push_devices d
    WHERE d.user_id=? AND d.mode!='off' AND d.topic IN (${topics.map(() => "?").join(",")})`,
    )
      .bind(modes.agents ?? null, userId, ...topics)
      .all<AgentPushDevice>(),
  );
  return results;
});

/** Don't delete a freshly rotated/re-registered token because an older send failed. */
export const invalidate = Effect.fnUntraced(function* (
  env: Env,
  device: PushDevice,
): Effect.fn.Return<void, Error> {
  yield* attempt(() =>
    env.DB.prepare("DELETE FROM push_devices WHERE session_id=? AND token=? AND updated_at=?")
      .bind(device.session_id, device.token, device.updated_at)
      .run(),
  );
});

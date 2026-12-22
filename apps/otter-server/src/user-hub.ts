import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { PreventSchedulerYield } from "effect/Scheduler";
import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { deliverToAll } from "./delivery.ts";
/**
 * One Durable Object per Otter account: holds the WebSocket of every device
 * signed in to it and fans relay events out to them. Uses hibernation, so
 * idle connections cost nothing, and answers `ping` with `pong` without
 * waking up.
 */

import { DurableObject } from "cloudflare:workers";
import type { AgentSyncRequest, AgentSyncResponse } from "@otter/contracts/agent-sync";
import {
  AGENT_COALESCE_MS,
  AGENT_ESCALATE_MS,
  type AgentPointer,
  ORIGIN_TTL_MS,
  type PresenceDevice,
  type RelayEvent,
  WATCHING_FOR_MS,
} from "@otter/contracts/relay";
import { AgentData, oldAccountData } from "./agent-sync.ts";
import { retryingReset } from "./durable-objects.ts";
import * as apns from "./apns.ts";
import * as push from "./push.ts";
import { type DeviceReport, deviceReport } from "./device-reports.ts";
import {
  connection,
  type Connection,
  type NotificationFailure,
} from "./notification-connections.ts";
import { stillEligible } from "./notification-providers.ts";
import type { Env } from "./env.ts";

type VerifiedMessage = {
  provider: "gmail" | "outlook" | "imap";
  messageId: string;
  inbox: boolean;
  generation: string;
  folder?: string;
  uidValidity?: number;
};

type PendingPush = {
  userId: string;
  email: string;
  historyId: string;
  attempts: number;
  due: number;
  verified?: VerifiedMessage;
  inboxMessage?: VerifiedMessage;
};

/** An alert an iPhone got for a message, until the message is read or deleted. */
type MailAlert = { id: string; at: number; sessions: string[] };

const MAIL_ALERTS_KEPT_MS = 3 * 86_400_000;
const MAIL_CLEARS_KEPT_MS = 86_400_000;

type PendingAgentPush = {
  userId: string;
  pointer: AgentPointer;
  due: number;
};

/** The last alert the iPhones got for a chat, until it's opened or answered elsewhere. */
type PushedAgent = {
  userId: string;
  ask: string;
};

type SessionOrigin = {
  device: PresenceDevice;
  at: number;
};

export const SESSION_HEADER = "x-otter-session";

/** Kept with a device's socket: the agent session it has on screen, whether the computer is active, and when it said so. */
const attachment = S.Struct({
  session: S.optional(S.String),
  active: S.optional(S.Boolean),
  device: S.optional(S.Literals(["web", "desktop", "ios"])),
  at: S.optional(S.Finite),
});
const read = S.decodeUnknownOption(attachment);
type Attachment = typeof attachment.Type;

/** Sends an agent pointer to every eligible Otter Agents iPhone, respecting the account's mode. */
export const deliverAgentPush = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  pointer: AgentPointer,
  modes: push.NotificationModes,
): Effect.fn.Return<void, Error> {
  if (!apns.configured(env)) return;
  const devices = yield* push.agentDevices(env, userId, modes);
  yield* deliverToAll(
    devices,
    Effect.fnUntraced(function* (device) {
      if (pointer.kind === "finished" && device.agent_notification_mode === "needs-you") return;
      const result = yield* apns.sendAgent(env, device, userId, pointer);
      if (result === "invalid") yield* push.invalidate(env, device);
    }),
  );
});

/** Tells the account's Otter Agents iPhones to remove a chat's alerts. */
export const clearAgentPush = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  sessionKey: string,
  modes: push.NotificationModes,
): Effect.fn.Return<void, Error> {
  if (!apns.configured(env)) return;
  const devices = yield* push.agentDevices(env, userId, modes);
  yield* deliverToAll(
    devices,
    Effect.fnUntraced(function* (device) {
      const result = yield* apns.clearAgent(env, device, userId, sessionKey);
      if (result === "invalid") yield* push.invalidate(env, device);
    }),
  );
});

const askOf = (pointer: AgentPointer) =>
  pointer.approvalId
    ? `approval:${pointer.approvalId}`
    : pointer.questionId
      ? `question:${pointer.questionId}`
      : pointer.kind;

// Only storage I/O may yield inside an input gate. A scheduler timer would let another event in.
function runHub<A>(work: Effect.Effect<A, Error>) {
  return Effect.runPromise(work.pipe(Effect.provideService(PreventSchedulerYield, true)));
}
export class UserHub extends DurableObject<Env> {
  private agentData: AgentData | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  private agents(): AgentData {
    this.agentData ??= new AgentData(this.ctx.storage, this.env.BETTER_AUTH_SECRET);
    return this.agentData;
  }

  /** A device's mutations and what changed since it last asked; the account's other devices hear of it. */
  agentSync(
    userId: string,
    sessionId: string,
    request: AgentSyncRequest,
  ): Promise<AgentSyncResponse> {
    return runHub(
      Effect.gen({ self: this }, function* () {
        const store = yield* this.store(userId);
        const before = yield* evaluate(() => store.head());
        const response = yield* store.sync(userId, request);
        if ((yield* evaluate(() => store.head())) !== before) {
          const message = JSON.stringify({ type: "agent-sync", email: "" } satisfies RelayEvent);
          for (const socket of this.ctx.getWebSockets()) {
            if (this.ctx.getTags(socket).includes(sessionId)) continue;
            try {
              socket.send(message);
            } catch {
              // Already closing; its device reconnects and catches up.
            }
          }
        }
        return response;
      }),
    );
  }

  /** The account's notification settings, for the pushes. */
  notificationModes(userId: string) {
    return runHub(this.modes(userId));
  }
  private modes(userId: string) {
    return Effect.gen({ self: this }, function* () {
      const store = yield* this.store(userId);
      const mode = (name: string) => {
        const value = store.preference(`settings:${name}`);
        return typeof value === "string" ? value : undefined;
      };
      return yield* evaluate(() => ({
        mail: mode("notificationsMode"),
        agents: mode("agentNotificationsMode"),
      }));
    });
  }

  private mailDevices(userId: string, email: string) {
    return Effect.gen({ self: this }, function* () {
      return yield* push.devices(this.env, userId, email, yield* this.modes(userId));
    });
  }

  private store(userId: string) {
    return Effect.gen({ self: this }, function* () {
      const store = yield* evaluate(() => this.agents());
      if (!(yield* evaluate(() => store.importedAccount()))) {
        const data = yield* this.oldAccountData(userId);
        yield* evaluate(() => store.importAccount(data));
      }
      return store;
    });
  }

  /** Where the relay kept preferences and mailboxes' profiles before this store: read once, into it. */
  private oldAccountData(userId: string) {
    return Effect.gen({ self: this }, function* () {
      const [preferences, mailboxes] = yield* Effect.all(
        [
          attempt(() =>
            this.env.DB.prepare("SELECT data FROM preferences WHERE user_id = ?")
              .bind(userId)
              .first<{ data: string }>(),
          ),
          attempt(() =>
            this.env.DB.prepare(
              `SELECT email, provider, imap, name, picture, display_name, color, custom_picture,
          alias_pictures, linked_at FROM linked_accounts WHERE user_id = ?`,
            )
              .bind(userId)
              .all<Parameters<typeof oldAccountData>[1][number]>(),
          ),
        ],
        { concurrency: "unbounded" },
      );
      return yield* evaluate(() =>
        oldAccountData(preferences ? JSON.parse(preferences.data) : null, mailboxes.results),
      );
    });
  }

  override fetch(request: Request) {
    return runHub(
      evaluate(() => {
        const sessionId = request.headers.get(SESSION_HEADER);
        if (!sessionId) return new Response("Missing session", { status: 400 });
        const { 0: client, 1: server } = new WebSocketPair();
        // Tagged with the session, so signing out closes exactly that device's sockets.
        this.ctx.acceptWebSocket(server, [sessionId]);
        return new Response(null, { status: 101, webSocket: client });
      }),
    );
  }

  publish(event: RelayEvent): number {
    const message = JSON.stringify(event);
    let delivered = 0;
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(message);
        delivered += 1;
      } catch {
        // Already closing; its device reconnects and catches up.
      }
    }
    return delivered;
  }

  queuePush(userId: string, email: string, _historyId: string) {
    return runHub(
      Effect.gen({ self: this }, function* () {
        // Legacy change markers never produce a visible alert. The provider watcher verifies additions.
        const mailboxes = this.env.NOTIFICATION_MAILBOX;
        if (mailboxes) {
          const id = mailboxes.idFromName(JSON.stringify([userId, email]));
          yield* retryingReset(
            () => mailboxes.get(id),
            (stub) => stub.changed(),
          );
        }
      }),
    );
  }

  queueVerifiedPush(userId: string, email: string, historyId: string, verified: VerifiedMessage) {
    return runHub(
      Effect.gen({ self: this }, function* () {
        if (!apns.configured(this.env)) return;
        if (!(yield* this.mailDevices(userId, email)).length) return;
        yield* attempt(() =>
          this.ctx.blockConcurrencyWhile(async () => {
            const previous = await this.ctx.storage.get<string>(`new-marker:${email}`);
            if (!apns.newer(historyId, previous)) return;
            const last = (await this.ctx.storage.get<number>(`last:${email}`)) ?? 0;
            const due = Math.max(Date.now() + 5000, last + 30_000);
            const existing = await this.ctx.storage.get<PendingPush>(`pending:${email}`);
            const nextDue = existing?.due ?? due;
            await this.ctx.storage.put({
              [`new-marker:${email}`]: historyId,
              [`pending:${email}`]: {
                userId,
                email,
                historyId,
                attempts: 0,
                due: nextDue,
                verified,
                inboxMessage: verified.inbox ? verified : existing?.inboxMessage,
              },
            });
            const alarm = await this.ctx.storage.getAlarm();
            if (!alarm || alarm > nextDue) await this.ctx.storage.setAlarm(nextDue);
          }),
        );
      }),
    );
  }

  override alarm() {
    return runHub(
      Effect.gen({ self: this }, function* () {
        const mail = yield* attempt(() =>
          this.ctx.storage.list<PendingPush>({ prefix: "pending:" }),
        );
        for (const [key, event] of mail)
          if (event.due <= Date.now()) yield* this.pushMail(key, event);
        const agents = yield* attempt(() =>
          this.ctx.storage.list<PendingAgentPush>({ prefix: "pending-agent:" }),
        );
        for (const [key, item] of agents)
          if (item.due <= Date.now()) yield* this.escalate(key, item);
        yield* this.scheduleNextAlarm();
      }),
    );
  }

  private scheduleNextAlarm() {
    return Effect.gen({ self: this }, function* () {
      const [mail, agents] = yield* Effect.all(
        [
          attempt(() => this.ctx.storage.list<PendingPush>({ prefix: "pending:" })),
          attempt(() => this.ctx.storage.list<PendingAgentPush>({ prefix: "pending-agent:" })),
        ],
        { concurrency: "unbounded" },
      );
      const dues = [...mail.values(), ...agents.values()].map((pending) => pending.due);
      if (dues.length) yield* attempt(() => this.ctx.storage.setAlarm(Math.min(...dues)));
    });
  }

  private escalate(key: string, { userId, pointer }: PendingAgentPush) {
    return Effect.gen({ self: this }, function* () {
      yield* attempt(() => this.ctx.storage.delete(key));
      if (pointer.sessionKey && this.watching(pointer.sessionKey)) return;
      yield* this.pushed(userId, pointer);
      yield* deliverAgentPush(this.env, userId, pointer, yield* this.modes(userId));
    });
  }

  private pushMail(key: string, event: PendingPush) {
    return Effect.gen({ self: this }, function* () {
      if (!event.verified) {
        yield* attempt(() => this.ctx.storage.delete(key));
        return;
      }
      let retryDelay = 0;
      for (const device of yield* this.mailDevices(event.userId, event.email))
        retryDelay = Math.max(
          retryDelay,
          yield* this.alertThenRetryDelay(event, event.verified, device),
        );
      yield* attempt(() => this.ctx.storage.put(`last:${event.email}`, Date.now()));
      yield* this.dropOrReschedule(key, event, retryDelay);
    });
  }

  private dropOrReschedule(key: string, event: PendingPush, retryDelay: number) {
    return Effect.gen({ self: this }, function* () {
      yield* attempt(() =>
        this.ctx.storage.transaction(async (storage) => {
          const latest = await storage.get<PendingPush>(key);
          if (!latest) return;
          if (latest.historyId !== event.historyId) {
            const due = Math.max(latest.due, Date.now() + Math.max(30_000, retryDelay));
            await storage.put(key, { ...latest, due });
            return;
          }
          if (retryDelay && event.attempts < 2)
            await storage.put(key, {
              ...event,
              attempts: event.attempts + 1,
              due: Date.now() + retryDelay,
            });
          else await storage.delete(key);
        }),
      );
    });
  }

  private alertThenRetryDelay(
    event: PendingPush,
    verified: VerifiedMessage,
    { session_id }: push.PushDevice,
  ) {
    return Effect.gen({ self: this }, function* () {
      const { userId, email, historyId } = event;
      const receipt = `new-sent:${session_id}:${email}`;
      if (!apns.newer(historyId, yield* attempt(() => this.ctx.storage.get<string>(receipt))))
        return 0;
      const registered = (yield* this.mailDevices(userId, email)).find(
        (device) => device.session_id === session_id,
      );
      if (!registered) return 0;
      const mode = registered.notification_mode;
      const message = mode === "inbox" ? event.inboxMessage : verified;
      if (!message) return 0;
      const grant = yield* this.readyGrant(userId, email, message.generation);
      if (!grant) return 0;

      const eligibility = yield* this.eligibility(grant, message, mode, receipt, historyId);
      if (eligibility === "retry") return 30_000;
      if (eligibility === "no") return 0;
      return yield* this.sendIfStillAllowed(event, message, registered, receipt);
    });
  }

  private sendIfStillAllowed(
    event: PendingPush,
    message: VerifiedMessage,
    registered: push.PushDevice,
    receipt: string,
  ) {
    return Effect.gen({ self: this }, function* () {
      const { userId, email } = event;
      const recipient = (yield* this.mailDevices(userId, email)).find(
        (device) =>
          device.session_id === registered.session_id && device.token === registered.token,
      );
      if (!recipient) return 0;
      if (recipient.notification_mode !== registered.notification_mode) return 5000;
      const grant = yield* connection(this.env, userId, email);
      if (grant?.generation !== message.generation) return 0;
      return yield* this.sendMailAlert(event, message, recipient, receipt);
    });
  }

  private readyGrant(userId: string, email: string, generation: string) {
    return Effect.gen({ self: this }, function* () {
      const ready = yield* attempt(() =>
        this.env.DB.prepare(
          "SELECT 1 FROM notification_connections WHERE user_id=? AND email=? AND generation=? AND status='ready'",
        )
          .bind(userId, email, generation)
          .first(),
      );
      if (!ready) return null;
      const grant = yield* connection(this.env, userId, email);
      return grant?.generation === generation ? grant : null;
    });
  }

  private eligibility(
    grant: Connection,
    message: VerifiedMessage,
    mode: push.PushDevice["notification_mode"],
    receipt: string,
    historyId: string,
  ) {
    const check: Effect.Effect<"yes" | "no", Error | NotificationFailure> = Effect.gen(
      { self: this },
      function* () {
        if (yield* stillEligible(this.env, grant, message, mode)) return "yes" as const;
        yield* attempt(() => this.ctx.storage.put(receipt, historyId));
        return "no" as const;
      },
    );
    return check.pipe(
      Effect.catchTag("NotificationFailure", (error) =>
        Effect.succeed(error.reauthorize ? "no" : "retry"),
      ),
      Effect.orElseSucceed(() => "retry"),
    );
  }

  private sendMailAlert(
    { userId, email, historyId, attempts }: PendingPush,
    { provider, messageId, folder, uidValidity }: VerifiedMessage,
    recipient: push.PushDevice,
    receipt: string,
  ) {
    return Effect.gen({ self: this }, function* () {
      const result = yield* apns.send(this.env, recipient, {
        version: 2,
        userId,
        email,
        historyId,
        mode: recipient.notification_mode,
        provider,
        messageId,
        ...(folder ? { folder } : {}),
        ...(uidValidity ? { uidValidity } : {}),
      });
      if (typeof result === "object") return result.retryAfterMs;
      if (result === "retry") return 30_000 * (attempts + 1);
      if (result === "invalid") yield* push.invalidate(this.env, recipient);
      yield* attempt(() => this.ctx.storage.put(receipt, historyId));
      const canTellWhenRead = provider !== "imap";
      if (result === "sent" && canTellWhenRead) yield* this.alerted(email, messageId, recipient);
      return 0;
    });
  }

  private alerted(email: string, id: string, device: push.PushDevice) {
    return Effect.gen({ self: this }, function* () {
      yield* attempt(() =>
        this.ctx.storage.transaction(async (storage) => {
          const kept = Date.now() - MAIL_ALERTS_KEPT_MS;
          const alerts = ((await storage.get<MailAlert[]>(`alerts:${email}`)) ?? []).filter(
            (alert) => alert.at > kept,
          );
          const existing = alerts.find((alert) => alert.id === id);
          if (existing) existing.sessions = [...new Set([...existing.sessions, device.session_id])];
          else alerts.push({ id, at: Date.now(), sessions: [device.session_id] });
          await storage.put(`alerts:${email}`, alerts.slice(-50));
        }),
      );
    });
  }

  /** The messages whose alerts iPhones may still show, for the mailbox's watcher to recheck. */
  mailAlerts(email: string) {
    return runHub(
      Effect.gen({ self: this }, function* () {
        const kept = Date.now() - MAIL_ALERTS_KEPT_MS;
        return ((yield* attempt(() => this.ctx.storage.get<MailAlert[]>(`alerts:${email}`))) ?? [])
          .filter((alert) => alert.at > kept)
          .map(({ id, at }) => ({ id, at }));
      }),
    );
  }

  /** These messages were read or deleted: the iPhones that alerted about them remove the alerts. */
  clearMail(userId: string, email: string, ids: string[]) {
    return runHub(
      Effect.gen({ self: this }, function* () {
        if (!apns.configured(this.env)) return;
        const gone = new Set(ids);
        const cleared = yield* attempt(() =>
          this.ctx.storage.transaction(async (storage) => {
            const alerts = (await storage.get<MailAlert[]>(`alerts:${email}`)) ?? [];
            const now = alerts.filter((alert) => gone.has(alert.id));
            if (!now.length) return null;
            const kept = Date.now() - MAIL_CLEARS_KEPT_MS;
            const recent = [
              ...now.map((alert) => ({ ...alert, at: Date.now() })),
              ...((await storage.get<MailAlert[]>(`cleared:${email}`)) ?? []).filter(
                (alert) => alert.at > kept && !gone.has(alert.id),
              ),
            ].slice(0, 30);
            await storage.put({
              [`alerts:${email}`]: alerts.filter((alert) => !gone.has(alert.id)),
              [`cleared:${email}`]: recent,
            });
            return { now, recent };
          }),
        );
        if (!cleared) return;
        const sessions = new Set(cleared.now.flatMap((alert) => alert.sessions));
        const devices = yield* this.mailDevices(userId, email);
        const env = this.env;
        yield* deliverToAll(
          devices.filter((device) => sessions.has(device.session_id)),
          Effect.fnUntraced(function* (device) {
            const messageIds = cleared.recent
              .filter((alert) => alert.sessions.includes(device.session_id))
              .map((alert) => alert.id);
            const result = yield* apns.clearMail(env, device, userId, email, messageIds);
            if (result === "invalid") yield* push.invalidate(env, device);
          }),
        );
      }),
    );
  }

  disconnect(sessionId?: string) {
    return runHub(
      Effect.gen({ self: this }, function* () {
        for (const socket of this.ctx.getWebSockets(sessionId)) {
          socket.close(4001, "Signed out");
        }
        if (!sessionId) yield* attempt(() => this.ctx.storage.deleteAll());
        else {
          for (const prefix of [`sent:${sessionId}:`, `new-sent:${sessionId}:`]) {
            const receipts = yield* attempt(() => this.ctx.storage.list({ prefix }));
            if (receipts.size) yield* attempt(() => this.ctx.storage.delete([...receipts.keys()]));
          }
        }
      }),
    );
  }

  forgetPush(email: string) {
    return runHub(
      Effect.gen({ self: this }, function* () {
        yield* attempt(() =>
          this.ctx.storage.delete([
            `pending:${email}`,
            `marker:${email}`,
            `new-marker:${email}`,
            `last:${email}`,
            `alerts:${email}`,
            `cleared:${email}`,
          ]),
        );
        for (const prefix of ["sent:", "new-sent:"]) {
          const receipts = yield* attempt(() => this.ctx.storage.list({ prefix }));
          const matching = [...receipts.keys()].filter((key) => key.endsWith(`:${email}`));
          if (matching.length) yield* attempt(() => this.ctx.storage.delete(matching));
        }
      }),
    );
  }

  /** A device of the account has this agent session on screen, with its window in front. */
  watching(session: string): boolean {
    const since = Date.now() - WATCHING_FOR_MS;
    return this.ctx.getWebSockets().some((socket) => {
      const said = Option.getOrUndefined(read(socket.deserializeAttachment()));
      return said?.session === session && (said.at ?? 0) > since;
    });
  }

  /** The user is actively using Otter on a desktop or web device right now. */
  computerActive(): boolean {
    const since = Date.now() - WATCHING_FOR_MS;
    return this.ctx.getWebSockets().some((socket) => {
      const said = Option.getOrUndefined(read(socket.deserializeAttachment()));
      return (
        (said?.device === "desktop" || said?.device === "web") &&
        said.active === true &&
        (said.at ?? 0) > since
      );
    });
  }

  private clearPendingAgent(target: string, askId?: string) {
    return Effect.gen({ self: this }, function* () {
      if (askId) {
        yield* attempt(() => this.ctx.storage.delete(`pending-agent:${target}:${askId}`));
        return;
      }
      const entries = yield* attempt(() =>
        this.ctx.storage.list({ prefix: `pending-agent:${target}:` }),
      );
      if (entries.size) yield* attempt(() => this.ctx.storage.delete([...entries.keys()]));
    });
  }

  /**
   * Decides how to route an agent pointer to iPhones:
   * - `suppress`: resolved, already on screen, redundant `finished`, or non-urgent while computer is active
   * - `delay`: blocking ask (`approval`/`question`) while computer is active — queued for escalation
   * - `push`: send to iPhones immediately (originated on iPhone, or computer is idle/away)
   */
  routeAgentPush(userId: string, pointer: AgentPointer) {
    return runHub(
      Effect.gen({ self: this }, function* () {
        const { sessionKey, kind } = pointer;
        const target = sessionKey ?? pointer.agentId;
        if (pointer.resolved) {
          yield* this.withdrawResolved(target, pointer);
          return "suppress";
        }
        if (sessionKey && this.watching(sessionKey)) {
          yield* this.clearPendingAgent(target);
          return "suppress";
        }

        const now = Date.now();
        const alertKey = `last-agent-alert:${target}`;
        if (kind === "finished" && (yield* this.alertedJustBefore(alertKey, now)))
          return "suppress";
        const isAtComputer =
          !(yield* this.startedOnPhone(sessionKey, now)) && this.computerActive();
        if (!isAtComputer) {
          if (kind !== "finished") yield* attempt(() => this.ctx.storage.put(alertKey, now));
          yield* this.pushed(userId, pointer);
          return "push";
        }
        if (kind !== "approval" && kind !== "question") return "suppress";
        yield* this.escalateLater(userId, pointer, alertKey, now);
        return "delay";
      }),
    );
  }

  private withdrawResolved(target: string, pointer: AgentPointer) {
    return Effect.gen({ self: this }, function* () {
      const ask = pointer.approvalId || pointer.questionId ? askOf(pointer) : undefined;
      yield* this.clearPendingAgent(target, ask);
      if (pointer.sessionKey) yield* this.clearPushed(pointer.sessionKey, ask);
    });
  }

  private alertedJustBefore(alertKey: string, now: number) {
    return Effect.gen({ self: this }, function* () {
      const last = yield* attempt(() => this.ctx.storage.get<number>(alertKey));
      return Boolean(last && now - last < AGENT_COALESCE_MS);
    });
  }

  private startedOnPhone(session: AgentPointer["sessionKey"], now: number) {
    return Effect.gen({ self: this }, function* () {
      if (!session) return false;
      const origin = yield* attempt(() => this.ctx.storage.get<SessionOrigin>(`origin:${session}`));
      if (!origin) return false;
      if (now - origin.at < ORIGIN_TTL_MS) return origin.device === "ios";
      yield* attempt(() => this.ctx.storage.delete(`origin:${session}`));
      return false;
    });
  }

  private escalateLater(userId: string, pointer: AgentPointer, alertKey: string, now: number) {
    return Effect.gen({ self: this }, function* () {
      const target = pointer.sessionKey ?? pointer.agentId;
      const pendingKey = `pending-agent:${target}:${askOf(pointer)}`;
      const escalateMs = Number(this.env.AGENT_ESCALATE_MS) || AGENT_ESCALATE_MS;
      const existing = yield* attempt(() => this.ctx.storage.get<PendingAgentPush>(pendingKey));
      const due = Math.min(existing?.due ?? Infinity, now + escalateMs);
      yield* attempt(() =>
        this.ctx.storage.put({
          [pendingKey]: { userId, pointer, due } satisfies PendingAgentPush,
          [alertKey]: now,
        }),
      );
      const alarm = yield* attempt(() => this.ctx.storage.getAlarm());
      if (!alarm || alarm > due) yield* attempt(() => this.ctx.storage.setAlarm(due));
    });
  }

  private pushed(userId: string, pointer: AgentPointer) {
    return Effect.gen({ self: this }, function* () {
      if (!pointer.sessionKey) return;
      yield* attempt(() =>
        this.ctx.storage.put(`pushed-agent:${pointer.sessionKey}`, {
          userId,
          ask: askOf(pointer),
        } satisfies PushedAgent),
      );
    });
  }

  /** The chat was opened, or its ask (`ask`, else any) answered, on another device: the iPhones' alert for it goes. */
  private clearPushed(session: string, ask?: string) {
    return Effect.gen({ self: this }, function* () {
      const key = `pushed-agent:${session}`;
      const pushed = yield* attempt(() => this.ctx.storage.get<PushedAgent>(key));
      if (!pushed || (ask && pushed.ask !== ask)) return;
      yield* attempt(() => this.ctx.storage.delete(key));
      yield* clearAgentPush(this.env, pushed.userId, session, yield* this.modes(pushed.userId));
    });
  }

  /** Besides `ping` (answered without waking up), a device reports its presence, watched session, sent origin, or resolved ask. */
  override webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    return runHub(
      Effect.gen({ self: this }, function* () {
        if (typeof message !== "string" || message.length > 600) return;
        const report = deviceReport(message);
        switch (report?.type) {
          case "watching":
            return yield* this.nowWatching(socket, report);
          case "sent":
            return yield* this.keepOrigin(report);
          case "resolved":
            yield* this.clearPendingAgent(report.session, report.id);
            yield* this.clearPushed(report.session, report.id);
        }
      }),
    );
  }

  private nowWatching(
    socket: WebSocket,
    { session, active, device }: Extract<DeviceReport, { type: "watching" }>,
  ) {
    return Effect.gen({ self: this }, function* () {
      socket.serializeAttachment({ session, active, device, at: Date.now() } satisfies Attachment);
      if (!session) return;
      yield* this.clearPendingAgent(session);
      const clearsItsOwnAlerts = device === "ios";
      if (clearsItsOwnAlerts)
        yield* attempt(() => this.ctx.storage.delete(`pushed-agent:${session}`));
      else yield* this.clearPushed(session);
    });
  }

  private keepOrigin({ session, device, at: sentAt }: Extract<DeviceReport, { type: "sent" }>) {
    return Effect.gen({ self: this }, function* () {
      const now = Date.now();
      const at = Math.min(now, sentAt ?? now);
      if (now - at >= ORIGIN_TTL_MS) return;
      const existing = yield* attempt(() =>
        this.ctx.storage.get<SessionOrigin>(`origin:${session}`),
      );
      if (existing && at < existing.at) return;
      yield* attempt(() =>
        this.ctx.storage.put(`origin:${session}`, { device, at } satisfies SessionOrigin),
      );
    });
  }

  override webSocketClose(socket: WebSocket, code: number, reason: string): void {
    try {
      socket.close(code, reason);
    } catch {
      // Codes like 1006 can't be echoed; the socket is gone either way.
    }
  }
}

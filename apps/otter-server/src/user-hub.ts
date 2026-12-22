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
import { connection, type Connection, NotificationFailure } from "./notification-connections.ts";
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
type Attachment = {
  session?: string;
  active?: boolean;
  device?: PresenceDevice;
  at?: number;
};

/** Sends an agent pointer to every eligible Otter Agents iPhone, respecting the account's mode. */
export async function deliverAgentPush(
  env: Env,
  userId: string,
  pointer: AgentPointer,
  modes: push.NotificationModes,
): Promise<void> {
  if (!apns.configured(env)) return;
  const devices = await push.agentDevices(env, userId, modes);
  await Effect.runPromise(
    deliverToAll(devices, async (device) => {
      if (pointer.kind === "finished" && device.agent_notification_mode === "needs-you") return;
      const result = await apns.sendAgent(env, device, userId, pointer);
      if (result === "invalid") await push.invalidate(env, device);
    }),
  );
}

/** Tells the account's Otter Agents iPhones to remove a chat's alerts. */
export async function clearAgentPush(
  env: Env,
  userId: string,
  sessionKey: string,
  modes: push.NotificationModes,
): Promise<void> {
  if (!apns.configured(env)) return;
  const devices = await push.agentDevices(env, userId, modes);
  await Effect.runPromise(
    deliverToAll(devices, async (device) => {
      const result = await apns.clearAgent(env, device, userId, sessionKey);
      if (result === "invalid") await push.invalidate(env, device);
    }),
  );
}

const askOf = (pointer: AgentPointer) =>
  pointer.approvalId
    ? `approval:${pointer.approvalId}`
    : pointer.questionId
      ? `question:${pointer.questionId}`
      : pointer.kind;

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
  async agentSync(
    userId: string,
    sessionId: string,
    request: AgentSyncRequest,
  ): Promise<AgentSyncResponse> {
    const store = await this.store(userId);
    const before = store.head();
    const response = await store.sync(userId, request);
    if (store.head() !== before) {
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
  }

  /** The account's notification settings, for the pushes. */
  async notificationModes(userId: string): Promise<push.NotificationModes> {
    const store = await this.store(userId);
    const mode = (name: string) => {
      const value = store.preference(`settings:${name}`);
      return typeof value === "string" ? value : undefined;
    };
    return { mail: mode("notificationsMode"), agents: mode("agentNotificationsMode") };
  }

  private async mailDevices(userId: string, email: string): Promise<push.PushDevice[]> {
    return push.devices(this.env, userId, email, await this.notificationModes(userId));
  }

  private async store(userId: string): Promise<AgentData> {
    const store = this.agents();
    if (!store.importedAccount()) store.importAccount(await this.oldAccountData(userId));
    return store;
  }

  /** Where the relay kept preferences and mailboxes' profiles before this store: read once, into it. */
  private async oldAccountData(userId: string) {
    const [preferences, mailboxes] = await Promise.all([
      this.env.DB.prepare("SELECT data FROM preferences WHERE user_id = ?")
        .bind(userId)
        .first<{ data: string }>(),
      this.env.DB.prepare(
        `SELECT email, provider, imap, name, picture, display_name, color, custom_picture,
          alias_pictures, linked_at FROM linked_accounts WHERE user_id = ?`,
      )
        .bind(userId)
        .all<Parameters<typeof oldAccountData>[1][number]>(),
    ]);
    return oldAccountData(preferences ? JSON.parse(preferences.data) : null, mailboxes.results);
  }

  override async fetch(request: Request): Promise<Response> {
    const sessionId = request.headers.get(SESSION_HEADER);
    if (!sessionId) return new Response("Missing session", { status: 400 });
    const { 0: client, 1: server } = new WebSocketPair();
    // Tagged with the session, so signing out closes exactly that device's sockets.
    this.ctx.acceptWebSocket(server, [sessionId]);
    return new Response(null, { status: 101, webSocket: client });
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

  async queuePush(userId: string, email: string, _historyId: string): Promise<void> {
    // Legacy change markers never produce a visible alert. The provider watcher verifies additions.
    const mailboxes = this.env.NOTIFICATION_MAILBOX;
    if (mailboxes) {
      const id = mailboxes.idFromName(JSON.stringify([userId, email]));
      await retryingReset(
        () => mailboxes.get(id),
        (stub) => stub.changed(),
      );
    }
  }

  async queueVerifiedPush(
    userId: string,
    email: string,
    historyId: string,
    verified: VerifiedMessage,
  ): Promise<void> {
    if (!apns.configured(this.env)) return;
    if (!(await this.mailDevices(userId, email)).length) return;
    await this.ctx.blockConcurrencyWhile(async () => {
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
    });
  }

  override async alarm(): Promise<void> {
    const mail = await this.ctx.storage.list<PendingPush>({ prefix: "pending:" });
    for (const [key, event] of mail) if (event.due <= Date.now()) await this.pushMail(key, event);
    const agents = await this.ctx.storage.list<PendingAgentPush>({ prefix: "pending-agent:" });
    for (const [key, item] of agents) if (item.due <= Date.now()) await this.escalate(key, item);
    await this.scheduleNextAlarm();
  }

  private async scheduleNextAlarm(): Promise<void> {
    const [mail, agents] = await Promise.all([
      this.ctx.storage.list<PendingPush>({ prefix: "pending:" }),
      this.ctx.storage.list<PendingAgentPush>({ prefix: "pending-agent:" }),
    ]);
    const dues = [...mail.values(), ...agents.values()].map((pending) => pending.due);
    if (dues.length) await this.ctx.storage.setAlarm(Math.min(...dues));
  }

  private async escalate(key: string, { userId, pointer }: PendingAgentPush): Promise<void> {
    await this.ctx.storage.delete(key);
    if (pointer.sessionKey && this.watching(pointer.sessionKey)) return;
    await this.pushed(userId, pointer);
    await deliverAgentPush(this.env, userId, pointer, await this.notificationModes(userId));
  }

  private async pushMail(key: string, event: PendingPush): Promise<void> {
    if (!event.verified) {
      await this.ctx.storage.delete(key);
      return;
    }
    let retryDelay = 0;
    for (const device of await this.mailDevices(event.userId, event.email))
      retryDelay = Math.max(
        retryDelay,
        await this.alertThenRetryDelay(event, event.verified, device),
      );
    await this.ctx.storage.put(`last:${event.email}`, Date.now());
    await this.dropOrReschedule(key, event, retryDelay);
  }

  private async dropOrReschedule(
    key: string,
    event: PendingPush,
    retryDelay: number,
  ): Promise<void> {
    await this.ctx.storage.transaction(async (storage) => {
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
    });
  }

  private async alertThenRetryDelay(
    event: PendingPush,
    verified: VerifiedMessage,
    { session_id }: push.PushDevice,
  ): Promise<number> {
    const { userId, email, historyId } = event;
    const receipt = `new-sent:${session_id}:${email}`;
    if (!apns.newer(historyId, await this.ctx.storage.get<string>(receipt))) return 0;
    const registered = (await this.mailDevices(userId, email)).find(
      (device) => device.session_id === session_id,
    );
    if (!registered) return 0;
    const mode = registered.notification_mode;
    const message = mode === "inbox" ? event.inboxMessage : verified;
    if (!message) return 0;
    const grant = await this.readyGrant(userId, email, message.generation);
    if (!grant) return 0;

    const eligibility = await this.eligibility(grant, message, mode, receipt, historyId);
    if (eligibility === "retry") return 30_000;
    if (eligibility === "no") return 0;
    return this.sendIfStillAllowed(event, message, registered, receipt);
  }

  private async sendIfStillAllowed(
    event: PendingPush,
    message: VerifiedMessage,
    registered: push.PushDevice,
    receipt: string,
  ): Promise<number> {
    const { userId, email } = event;
    const recipient = (await this.mailDevices(userId, email)).find(
      (device) => device.session_id === registered.session_id && device.token === registered.token,
    );
    if (!recipient) return 0;
    if (recipient.notification_mode !== registered.notification_mode) return 5000;
    const grant = await connection(this.env, userId, email);
    if (grant?.generation !== message.generation) return 0;
    return this.sendMailAlert(event, message, recipient, receipt);
  }

  private async readyGrant(userId: string, email: string, generation: string) {
    const ready = await this.env.DB.prepare(
      "SELECT 1 FROM notification_connections WHERE user_id=? AND email=? AND generation=? AND status='ready'",
    )
      .bind(userId, email, generation)
      .first();
    if (!ready) return null;
    const grant = await connection(this.env, userId, email);
    return grant?.generation === generation ? grant : null;
  }

  private async eligibility(
    grant: Connection,
    message: VerifiedMessage,
    mode: push.PushDevice["notification_mode"],
    receipt: string,
    historyId: string,
  ): Promise<"yes" | "no" | "retry"> {
    try {
      if (await stillEligible(this.env, grant, message, mode)) return "yes";
      await this.ctx.storage.put(receipt, historyId);
      return "no";
    } catch (error) {
      const needsUser = error instanceof NotificationFailure && error.reauthorize;
      return needsUser ? "no" : "retry";
    }
  }

  private async sendMailAlert(
    { userId, email, historyId, attempts }: PendingPush,
    { provider, messageId, folder, uidValidity }: VerifiedMessage,
    recipient: push.PushDevice,
    receipt: string,
  ): Promise<number> {
    const result = await apns.send(this.env, recipient, {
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
    if (result === "invalid") await push.invalidate(this.env, recipient);
    await this.ctx.storage.put(receipt, historyId);
    const canTellWhenRead = provider !== "imap";
    if (result === "sent" && canTellWhenRead) await this.alerted(email, messageId, recipient);
    return 0;
  }

  private async alerted(email: string, id: string, device: push.PushDevice): Promise<void> {
    await this.ctx.storage.transaction(async (storage) => {
      const kept = Date.now() - MAIL_ALERTS_KEPT_MS;
      const alerts = ((await storage.get<MailAlert[]>(`alerts:${email}`)) ?? []).filter(
        (alert) => alert.at > kept,
      );
      const existing = alerts.find((alert) => alert.id === id);
      if (existing) existing.sessions = [...new Set([...existing.sessions, device.session_id])];
      else alerts.push({ id, at: Date.now(), sessions: [device.session_id] });
      await storage.put(`alerts:${email}`, alerts.slice(-50));
    });
  }

  /** The messages whose alerts iPhones may still show, for the mailbox's watcher to recheck. */
  async mailAlerts(email: string): Promise<{ id: string; at: number }[]> {
    const kept = Date.now() - MAIL_ALERTS_KEPT_MS;
    return ((await this.ctx.storage.get<MailAlert[]>(`alerts:${email}`)) ?? [])
      .filter((alert) => alert.at > kept)
      .map(({ id, at }) => ({ id, at }));
  }

  /** These messages were read or deleted: the iPhones that alerted about them remove the alerts. */
  async clearMail(userId: string, email: string, ids: string[]): Promise<void> {
    if (!apns.configured(this.env)) return;
    const gone = new Set(ids);
    const cleared = await this.ctx.storage.transaction(async (storage) => {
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
    });
    if (!cleared) return;
    const sessions = new Set(cleared.now.flatMap((alert) => alert.sessions));
    const devices = await this.mailDevices(userId, email);
    await Effect.runPromise(
      deliverToAll(
        devices.filter((device) => sessions.has(device.session_id)),
        async (device) => {
          const messageIds = cleared.recent
            .filter((alert) => alert.sessions.includes(device.session_id))
            .map((alert) => alert.id);
          const result = await apns.clearMail(this.env, device, userId, email, messageIds);
          if (result === "invalid") await push.invalidate(this.env, device);
        },
      ),
    );
  }

  async disconnect(sessionId?: string): Promise<void> {
    for (const socket of this.ctx.getWebSockets(sessionId)) {
      socket.close(4001, "Signed out");
    }
    if (!sessionId) await this.ctx.storage.deleteAll();
    else {
      for (const prefix of [`sent:${sessionId}:`, `new-sent:${sessionId}:`]) {
        const receipts = await this.ctx.storage.list({ prefix });
        if (receipts.size) await this.ctx.storage.delete([...receipts.keys()]);
      }
    }
  }

  async forgetPush(email: string): Promise<void> {
    await this.ctx.storage.delete([
      `pending:${email}`,
      `marker:${email}`,
      `new-marker:${email}`,
      `last:${email}`,
      `alerts:${email}`,
      `cleared:${email}`,
    ]);
    for (const prefix of ["sent:", "new-sent:"]) {
      const receipts = await this.ctx.storage.list({ prefix });
      const matching = [...receipts.keys()].filter((key) => key.endsWith(`:${email}`));
      if (matching.length) await this.ctx.storage.delete(matching);
    }
  }

  /** A device of the account has this agent session on screen, with its window in front. */
  watching(session: string): boolean {
    const since = Date.now() - WATCHING_FOR_MS;
    return this.ctx.getWebSockets().some((socket) => {
      const said = socket.deserializeAttachment() as Attachment | null;
      return said?.session === session && (said.at ?? 0) > since;
    });
  }

  /** The user is actively using Otter on a desktop or web device right now. */
  computerActive(): boolean {
    const since = Date.now() - WATCHING_FOR_MS;
    return this.ctx.getWebSockets().some((socket) => {
      const said = socket.deserializeAttachment() as Attachment | null;
      return (
        (said?.device === "desktop" || said?.device === "web") &&
        said.active === true &&
        (said.at ?? 0) > since
      );
    });
  }

  private async clearPendingAgent(target: string, askId?: string): Promise<void> {
    if (askId) {
      await this.ctx.storage.delete(`pending-agent:${target}:${askId}`);
      return;
    }
    const entries = await this.ctx.storage.list({ prefix: `pending-agent:${target}:` });
    if (entries.size) await this.ctx.storage.delete([...entries.keys()]);
  }

  /**
   * Decides how to route an agent pointer to iPhones:
   * - `suppress`: resolved, already on screen, redundant `finished`, or non-urgent while computer is active
   * - `delay`: blocking ask (`approval`/`question`) while computer is active — queued for escalation
   * - `push`: send to iPhones immediately (originated on iPhone, or computer is idle/away)
   */
  async routeAgentPush(
    userId: string,
    pointer: AgentPointer,
  ): Promise<"push" | "suppress" | "delay"> {
    const { sessionKey, kind } = pointer;
    const target = sessionKey ?? pointer.agentId;
    if (pointer.resolved) {
      await this.withdrawResolved(target, pointer);
      return "suppress";
    }
    if (sessionKey && this.watching(sessionKey)) {
      await this.clearPendingAgent(target);
      return "suppress";
    }

    const now = Date.now();
    const alertKey = `last-agent-alert:${target}`;
    if (kind === "finished" && (await this.alertedJustBefore(alertKey, now))) return "suppress";
    const isAtComputer = !(await this.startedOnPhone(sessionKey, now)) && this.computerActive();
    if (!isAtComputer) {
      if (kind !== "finished") await this.ctx.storage.put(alertKey, now);
      await this.pushed(userId, pointer);
      return "push";
    }
    if (kind !== "approval" && kind !== "question") return "suppress";
    await this.escalateLater(userId, pointer, alertKey, now);
    return "delay";
  }

  private async withdrawResolved(target: string, pointer: AgentPointer): Promise<void> {
    const ask = pointer.approvalId || pointer.questionId ? askOf(pointer) : undefined;
    await this.clearPendingAgent(target, ask);
    if (pointer.sessionKey) await this.clearPushed(pointer.sessionKey, ask);
  }

  private async alertedJustBefore(alertKey: string, now: number): Promise<boolean> {
    const last = await this.ctx.storage.get<number>(alertKey);
    return Boolean(last && now - last < AGENT_COALESCE_MS);
  }

  private async startedOnPhone(session: AgentPointer["sessionKey"], now: number): Promise<boolean> {
    if (!session) return false;
    const origin = await this.ctx.storage.get<SessionOrigin>(`origin:${session}`);
    if (!origin) return false;
    if (now - origin.at < ORIGIN_TTL_MS) return origin.device === "ios";
    await this.ctx.storage.delete(`origin:${session}`);
    return false;
  }

  private async escalateLater(
    userId: string,
    pointer: AgentPointer,
    alertKey: string,
    now: number,
  ): Promise<void> {
    const target = pointer.sessionKey ?? pointer.agentId;
    const pendingKey = `pending-agent:${target}:${askOf(pointer)}`;
    const escalateMs = Number(this.env.AGENT_ESCALATE_MS) || AGENT_ESCALATE_MS;
    const existing = await this.ctx.storage.get<PendingAgentPush>(pendingKey);
    const due = Math.min(existing?.due ?? Infinity, now + escalateMs);
    await this.ctx.storage.put({
      [pendingKey]: { userId, pointer, due } satisfies PendingAgentPush,
      [alertKey]: now,
    });
    const alarm = await this.ctx.storage.getAlarm();
    if (!alarm || alarm > due) await this.ctx.storage.setAlarm(due);
  }

  private async pushed(userId: string, pointer: AgentPointer): Promise<void> {
    if (!pointer.sessionKey) return;
    await this.ctx.storage.put(`pushed-agent:${pointer.sessionKey}`, {
      userId,
      ask: askOf(pointer),
    } satisfies PushedAgent);
  }

  /** The chat was opened, or its ask (`ask`, else any) answered, on another device: the iPhones' alert for it goes. */
  private async clearPushed(session: string, ask?: string): Promise<void> {
    const key = `pushed-agent:${session}`;
    const pushed = await this.ctx.storage.get<PushedAgent>(key);
    if (!pushed || (ask && pushed.ask !== ask)) return;
    await this.ctx.storage.delete(key);
    await clearAgentPush(
      this.env,
      pushed.userId,
      session,
      await this.notificationModes(pushed.userId),
    );
  }

  /** Besides `ping` (answered without waking up), a device reports its presence, watched session, sent origin, or resolved ask. */
  override async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string" || message.length > 600) return;
    const report = deviceReport(message);
    switch (report?.type) {
      case "watching":
        return this.nowWatching(socket, report);
      case "sent":
        return this.keepOrigin(report);
      case "resolved":
        await this.clearPendingAgent(report.session, report.id);
        await this.clearPushed(report.session, report.id);
    }
  }

  private async nowWatching(
    socket: WebSocket,
    { session, active, device }: Extract<DeviceReport, { type: "watching" }>,
  ): Promise<void> {
    socket.serializeAttachment({ session, active, device, at: Date.now() } satisfies Attachment);
    if (!session) return;
    await this.clearPendingAgent(session);
    const clearsItsOwnAlerts = device === "ios";
    if (clearsItsOwnAlerts) await this.ctx.storage.delete(`pushed-agent:${session}`);
    else await this.clearPushed(session);
  }

  private async keepOrigin({
    session,
    device,
    at: sentAt,
  }: Extract<DeviceReport, { type: "sent" }>): Promise<void> {
    const now = Date.now();
    const at = Math.min(now, sentAt ?? now);
    if (now - at >= ORIGIN_TTL_MS) return;
    const existing = await this.ctx.storage.get<SessionOrigin>(`origin:${session}`);
    if (existing && at < existing.at) return;
    await this.ctx.storage.put(`origin:${session}`, { device, at } satisfies SessionOrigin);
  }

  override webSocketClose(socket: WebSocket, code: number, reason: string): void {
    try {
      socket.close(code, reason);
    } catch {
      // Codes like 1006 can't be echoed; the socket is gone either way.
    }
  }
}

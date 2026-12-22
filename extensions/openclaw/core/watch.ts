import type * as Fiber from "effect/Fiber";
import { logger, type AgentRun } from "@otter/core/extension-kit";
import { isNotConfigured, type Gateway } from "./gateway.ts";
import { ownsRun, AGENT_RUN, type Turn } from "./run-state.ts";
import {
  remember,
  type Watching,
  CHANGE_SETTLE_MS,
  DELIVERED_BACKLOG_MS,
  cursorOf,
  newRuns,
  rowsAfter,
  agentRunsSince,
  deliveredSince,
  type Pointer,
  tappedRuns,
  DELIVERY_WRITTEN_MS,
} from "./deliveries.ts";
import { runOf, isDelivery } from "./transcript.ts";
import { ownValue, sendKeyOf } from "./rows.ts";
import {
  agentNames,
  deliveredAt,
  agentOf,
  shortDate,
  sessionTitle,
  type Job,
  scheduleText,
  JOB_CACHE_MS,
} from "./titles.ts";
import { type Session, type Methods, RECONNECT_DELAYS_MS } from "./session.ts";

interface Reading {
  key: string;
  isWatched: boolean;
  cursor: string | undefined;
  backlog: number;
  since: number;
  active: string[];
  changedAt: number;
}

interface ReadRows {
  sessionId: string | undefined;
  rows: Record<string, unknown>[];
  active: string[];
}

const isQuiet = ({ active, changedAt, since, backlog }: Reading): boolean =>
  active.length === 0 && changedAt <= since && changedAt <= backlog;

const automationTitle = (delivery: AgentRun["delivery"], at?: number): string | undefined =>
  delivery?.kind === "automation" && delivery.name
    ? `${delivery.name} · ${shortDate(at ?? Date.now())}`
    : undefined;

export function createWatcher({ connection, activity, turns, listeners, closeListeners }: Session) {
  const { gateway } = connection;

  let watching: Watching | null = null;

  let watchedClient: Gateway["client"] | null = null;

  let rewatch: Fiber.Fiber<void> | undefined;

  let rewatchPending = false;

  /** Runs already reported, or another device's continuation. */
  const announced = new Set<string>();

  /** Runs of messages sent to a watched session, from any device. */
  const sent = new Set<string>();

  /** Sessions whose run yielded: the run that starts next is its continuation, followed where it was sent. */
  const continuing = new Set<string>();

  /**
   * Runs in a watched session seen starting and not yet ended. The gateway lists a call's runs
   * (what the voice asked of the agent) neither as active nor in the history until they write.
   */
  const going = new Set<string>();

  const turnsIn = (sessionKey: string): Turn[] =>
    [...turns.values()].filter((turn) => turn.sessionKey === sessionKey);

  function announce(
    sessionKey: string,
    runId: string,
    {
      title,
      deliveredAt,
      delivery,
    }: { title?: string; deliveredAt?: number; delivery?: AgentRun["delivery"] } = {},
  ): void {
    const watched = watching?.sessions.has(sessionKey);
    if (!watching || (!watched && !pointed.has(sessionKey))) return;
    if (announced.has(runId) || sent.has(runId)) return;
    if (!delivery && turnsIn(sessionKey).some((turn) => !turn.ending || ownsRun(turn, runId)))
      return;
    remember(announced, runId);
    logger.info("agent", "openclaw run of its own", { runId });
    watching.started({
      sessionId: sessionKey,
      requestId: `${AGENT_RUN}${runId}`,
      ...(!watched && { chat: { title: title ?? "OpenClaw" } }),
      ...(deliveredAt !== undefined && { deliveredAt }),
      ...(delivery && { delivery }),
    });
  }

  function onAgentEvent(sessionKey: string, payload: Record<string, unknown>): void {
    const { runId } = payload;
    if (payload.stream !== "lifecycle" || typeof runId !== "string") return;
    const phase = (payload.data as { phase?: unknown } | undefined)?.phase;
    if (phase === "end" || phase === "error") going.delete(runId);
    if (phase !== "start") return;
    remember(going, runId);
    const continuesYield = continuing.delete(sessionKey) && !sent.has(runId);
    if (continuesYield) remember(announced, runId);
    else announce(sessionKey, runId);
  }

  function onMessage(sessionKey: string, payload: Record<string, unknown>): void {
    const row = payload.message as Record<string, unknown> | undefined;
    const key = row?.role === "user" ? sendKeyOf(row) : undefined;
    if (!key) return;
    remember(sent, key);
    for (const turn of turnsIn(sessionKey)) {
      if (!turn.yielded || ownsRun(turn, key)) continue;
      continuing.delete(sessionKey);
      turn.finish({ requestId: turn.requestId, type: "done", responseId: null });
    }
  }

  function onSessionChanged(sessionKey: string): void {
    if (turnsIn(sessionKey).every((turn) => turn.ending)) catchUpSoon();
  }

  function onChat(sessionKey: string, payload: Record<string, unknown>): void {
    if (payload.state === "final" && payload.yielded === true) continuing.add(sessionKey);
  }

  const eventHandlers: Record<
    string,
    (sessionKey: string, payload: Record<string, unknown>) => void
  > = {
    agent: onAgentEvent,
    chat: onChat,
    "session.message": onMessage,
    "sessions.changed": onSessionChanged,
  };

  listeners.add(({ event, payload: received }) => {
    const payload = (received ?? {}) as Record<string, unknown>;
    const { sessionKey } = payload;
    if (typeof sessionKey !== "string" || !watching?.sessions.has(sessionKey)) return;
    ownValue(eventHandlers, event)?.(sessionKey, payload);
  });

  closeListeners.add((client) => {
    if (client !== watchedClient) return;
    watchedClient = null;
    scheduleWatch(RECONNECT_DELAYS_MS[0]);
  });

  function scheduleWatch(delay: number): void {
    if (activity.closed || !watching) return;
    rewatch?.interruptUnsafe();
    rewatchPending = true;
    rewatch = activity.after(delay, () => {
      rewatchPending = false;
      void ensureWatching(delay);
    });
  }

  async function ensureWatching(delay = 0): Promise<void> {
    if (!watching) return;
    try {
      const g = await gateway(watching.settings);
      if (activity.closed || !watching || connection.current?.client !== g.client) return;
      if (g.client === watchedClient) return;
      await g.client.request("sessions.subscribe", {});
      // What yielded while this device wasn't listening is read from history now.
      continuing.clear();
      await catchUpSessions(g);
      if (watching && connection.current?.client === g.client) watchedClient = g.client;
    } catch (error) {
      // No gateway to watch until one is connected (which watches again).
      if (isNotConfigured(error)) return;
      logger.info("agent", "openclaw watch failed", { error: String(error) });
      scheduleWatch(Math.min(Math.max(delay * 2, RECONNECT_DELAYS_MS[0]), 60_000));
    }
  }

  /**
   * Chats to catch up on whatever their last activity, from their last message
   * on (one just watched, or whose turn was just picked up again), until a catch-up gets through.
   */
  const fresh = new Set<string>();

  /**
   * Sessions the gateway delivered to that no chat here watches (a job that runs in a session of
   * its own, or a push tapped for a session with no chat here yet): caught up on like the agent's
   * Otter session, so they start a chat. True once what was delivered has had time to be written:
   * then the session's last run starts the chat even when nothing in it is new, and the pointer goes.
   */
  const pointed = new Map<string, Pointer>();

  function catchUpNow(): void {
    if (!watching) return;
    if (watchedClient)
      void connection.current?.ready.then(catchUpSessions).catch(() => {
        watchedClient = null;
        scheduleWatch(RECONNECT_DELAYS_MS[0]);
      });
    else void ensureWatching();
  }

  let catchingUp: Fiber.Fiber<void> | undefined;

  /** Once a burst of changes settles. */
  function catchUpSoon(): void {
    catchingUp?.interruptUnsafe();
    catchingUp = activity.after(CHANGE_SETTLE_MS, catchUpNow);
  }

  function readingOf(row: Record<string, unknown>, key: string): Reading {
    const watchedSince = watching?.sessions.get(key);
    const backlog = Date.now() - DELIVERED_BACKLOG_MS;
    const common = {
      key,
      backlog,
      active: (row.activeRunIds as string[] | undefined) ?? [],
      changedAt: Math.max(Number(row.lastActivityAt) || 0, Number(row.updatedAt) || 0),
    };
    if (watchedSince === undefined)
      return { ...common, isWatched: false, cursor: undefined, since: backlog };
    const cursor = watching?.cursors.get(key);
    return { ...common, isWatched: true, cursor, since: fresh.has(key) ? 0 : watchedSince };
  }

  const isUnchanged = ({ key, cursor, active, changedAt }: Reading): boolean =>
    cursor !== undefined && active.length === 0 && readAt.get(key) === changedAt;

  async function readHistory(g: Gateway, { key, isWatched }: Reading, limit: number) {
    const history = g.client.request<{
      sessionId?: string;
      messages?: Record<string, unknown>[];
      sessionInfo?: { activeRunIds?: string[] };
    }>("chat.history", { sessionKey: key, limit });
    return isWatched ? history : history.catch(() => null);
  }

  async function readRows(g: Gateway, reading: Reading): Promise<ReadRows | null> {
    const { key, isWatched, cursor, changedAt } = reading;
    const onlyNeedsCursor = isWatched && cursor === undefined && isQuiet(reading);
    const history = await readHistory(g, reading, onlyNeedsCursor ? 1 : 200);
    if (!history) return null;
    const { sessionId, messages, sessionInfo } = history;
    const rows = messages ?? [];
    readAt.set(key, changedAt);
    const readTo = cursorOf(sessionId, rows);
    if (isWatched && readTo && readTo !== cursor) watching?.read?.(key, readTo);
    if (onlyNeedsCursor) return null;
    const active = [...new Set([...reading.active, ...(sessionInfo?.activeRunIds ?? [])])];
    return { sessionId, rows, active };
  }

  function unseenRuns(
    { key, isWatched, cursor, since, backlog }: Reading,
    { sessionId, rows, active }: ReadRows,
    pointer: Pointer | undefined,
  ): string[] {
    if (cursor !== undefined)
      return newRuns(lastRun, key, rows, rowsAfter(rows, cursor, sessionId), active);
    lastRun.set(
      key,
      rows.findLast((m) => runOf(m) !== undefined && !isDelivery(m)),
    );
    const missed = [
      ...new Set([...agentRunsSince(rows, since, active), ...deliveredSince(rows, backlog)]),
    ];
    return !isWatched && pointer?.kind ? tappedRuns(missed, rows, active, pointer) : missed;
  }

  async function sessionsToCatchUp(
    g: Gateway,
    delivered: Map<string, Pointer>,
  ): Promise<Record<string, unknown>[]> {
    const { sessions = [] } = await g.client.request<{ sessions?: Record<string, unknown>[] }>(
      "sessions.list",
      { limit: 200 },
    );
    const listed = new Set(sessions.map((row) => String(row.key)));
    const unlisted = [...delivered.keys()].filter((key) => !listed.has(key));
    return [...sessions, ...unlisted.map((key) => ({ key }))];
  }

  async function announceRuns(
    g: Gateway,
    { key, isWatched }: Reading,
    session: Record<string, unknown>,
    rows: Record<string, unknown>[],
    runs: string[],
    agent: string | undefined,
  ): Promise<void> {
    for (const id of runs) {
      const at = deliveredAt(rows, id);
      const delivery = await deliveryOf(g, rows, id, agent);
      const title = isWatched
        ? undefined
        : (automationTitle(delivery, at) ?? sessionTitle(session) ?? agent);
      announce(key, id, { title, deliveredAt: at, delivery });
    }
  }

  async function catchUpSessions(g: Gateway): Promise<void> {
    const caught = new Set(fresh);
    const delivered = new Map(pointed);
    const started = new Set<string>();
    let names: Map<string, string> | undefined;
    for (const row of await sessionsToCatchUp(g, delivered)) {
      const key = String(row.key);
      const reading = readingOf(row, key);
      if ((!reading.isWatched && !delivered.has(key)) || isUnchanged(reading)) continue;
      const read = await readRows(g, reading);
      const runs = read ? unseenRuns(reading, read, delivered.get(key)) : [];
      if (!read || runs.length === 0) continue;
      names ??= await agentNames(g);
      started.add(key);
      await announceRuns(g, reading, row, read.rows, runs, names.get(agentOf(key)));
    }
    for (const key of caught) fresh.delete(key);
    forgetPointers(delivered, started);
  }

  function forgetPointers(read: Map<string, Pointer>, started: Set<string>): void {
    for (const [key, { settled }] of read) if (settled || started.has(key)) pointed.delete(key);
  }

  /** The gateway's session timestamp when this device last read it, so an unchanged one isn't read again. */
  const readAt = new Map<string, number>();

  /** The last row of a run read in each session: what follows it in a later read continues that run. */
  const lastRun = new Map<string, Record<string, unknown> | undefined>();

  /** The gateway's automations, by id: a finished one-shot is gone, so null. */
  const jobs = new Map<string, Promise<Job>>();

  function jobOf(g: Gateway, id: string): Promise<Job> {
    let job = jobs.get(id);
    if (!job) {
      job = g.client
        .request<{ name?: unknown; schedule?: Record<string, unknown> }>("cron.get", { id })
        .then((found) => ({
          ...(typeof found.name === "string" && found.name ? { name: found.name } : {}),
          ...(found.schedule ? { schedule: scheduleText(found.schedule) } : {}),
        }))
        .catch(() => null);
      jobs.set(id, job);
      // A job's name or schedule can change: read it again before long.
      activity.after(JOB_CACHE_MS, () => jobs.delete(id));
    }
    return job;
  }

  /**
   * What a delivery is: an automation's result (`automation-result`, with its job), or a message the
   * agent sent (`delivery-mirror`: the message tool). Nothing for a run.
   */
  async function deliveryOf(
    g: Gateway,
    rows: Record<string, unknown>[],
    runId: string,
    agent: string | undefined,
  ): Promise<AgentRun["delivery"]> {
    if (!runId.startsWith("delivery:")) return undefined;
    const row = rows.find((m) => runOf(m) === runId);
    if (row?.model !== "automation-result") {
      // The message tool's copy of a reply a turn of this chat sent (`<run>:message-tool:…`): its answer.
      const key = String(
        (row?.__openclaw as { idempotencyKey?: unknown } | undefined)?.idempotencyKey,
      );
      const sender = /^(.+?):message-tool:/.exec(key)?.[1];
      if (sender && rows.some((m) => runOf(m) === sender)) return undefined;
      return { kind: "message", ...(agent && { from: agent }) };
    }
    const jobId = (row.openclawAutomation as { jobId?: unknown } | undefined)?.jobId;
    const job = typeof jobId === "string" ? await jobOf(g, jobId) : null;
    return { kind: "automation", ...(typeof jobId === "string" ? { jobId } : {}), ...job };
  }
  const methods: Methods<"watch" | "delivered"> = {
    watch(settings, sessions, started, read) {
      const next = new Map(sessions.map((s) => [s.id, s.since]));
      const cursors = new Map(
        sessions.flatMap((s) => (s.cursor ? [[s.id, s.cursor] as const] : [])),
      );
      const before = watching?.sessions;
      // A chat watched after the first, or whose turn was picked up again (it caught up on nothing meanwhile).
      for (const [id, since] of next) {
        const was = before?.get(id);
        if (before && (was === undefined || (was === Number.MAX_SAFE_INTEGER && since !== was)))
          fresh.add(id);
      }
      watching = { settings, sessions: next, cursors, started, read };
      if (fresh.size > 0 && watchedClient)
        void connection.current?.ready.then(catchUpSessions).catch(() => {
          watchedClient = null;
          scheduleWatch(RECONNECT_DELAYS_MS[0]);
        });
      else void ensureWatching();
    },

    delivered(_settings, sessionKey, kind) {
      const catchUp = (settled: boolean) => {
        if (sessionKey?.startsWith("agent:") && !watching?.sessions.has(sessionKey)) {
          const prev = pointed.get(sessionKey);
          pointed.set(sessionKey, {
            settled: settled || prev?.settled === true,
            kind: kind ?? prev?.kind,
          });
        }
        catchUpNow();
      };
      catchUp(false);
      // Older gateways can announce the pointer before committing its transcript.
      activity.after(DELIVERY_WRITTEN_MS, () => catchUp(true));
    },
  };
  function reset(url: string) {
    if (watching) watching.settings = { ...watching.settings, url };
  }
  function close() {
    watching = null;
    fresh.clear();
    pointed.clear();
    readAt.clear();
    lastRun.clear();
    watchedClient = null;
    jobs.clear();
  }
  return {
    sent,
    announced,
    going,
    continuing,
    methods,
    reset,
    close,
    connected() {
      if (rewatchPending) scheduleWatch(0);
    },
  };
}

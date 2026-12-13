import type * as Fiber from "effect/Fiber";
import { logger, type AgentRun } from "@otter/core/extension-kit";
import { type Gateway } from "./gateway.ts";
import { ownsRun, AGENT_RUN, runChains } from "./run-state.ts";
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
  lastShownRun,
  DELIVERY_WRITTEN_MS,
} from "./deliveries.ts";
import { runOf, isDelivery } from "./transcript.ts";
import { sendKeyOf } from "./rows.ts";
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
    // A turn going in the chat follows its own runs; what was delivered meanwhile waits for it to end.
    if (!delivery)
      for (const turn of turns.values())
        if (turn.sessionKey === sessionKey && (!turn.ending || ownsRun(turn, runId))) return;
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

  listeners.add(({ event, payload }) => {
    const p = (payload ?? {}) as Record<string, unknown>;
    if (typeof p.sessionKey !== "string" || !watching?.sessions.has(p.sessionKey)) return;
    if (event === "agent" && p.stream === "lifecycle" && typeof p.runId === "string") {
      const phase = (p.data as { phase?: unknown } | undefined)?.phase;
      if (phase === "start") remember(going, p.runId);
      else if (phase === "end" || phase === "error") going.delete(p.runId);
    }
    // Written into the chat by no run of it (a scheduled job's result, kept here when it had no
    // channel to go to): only the session's change says so.
    if (event === "sessions.changed") {
      // A turn going in the chat follows it already.
      for (const turn of turns.values())
        if (turn.sessionKey === p.sessionKey && !turn.ending) return;
      return catchUpSoon();
    }
    const row = p.message as Record<string, unknown> | undefined;
    const key = event === "session.message" && row?.role === "user" ? sendKeyOf(row) : undefined;
    if (key) {
      remember(sent, key);
      // A message sent from elsewhere after a yield ends the turn waiting on it, as one sent here does.
      for (const turn of turns.values())
        if (turn.sessionKey === p.sessionKey && turn.yielded && !ownsRun(turn, key)) {
          continuing.delete(turn.sessionKey);
          turn.finish({ requestId: turn.requestId, type: "done", responseId: null });
        }
    }
    if (event === "chat" && p.state === "final" && p.yielded === true) continuing.add(p.sessionKey);
    const phase = (p.data as { phase?: unknown } | undefined)?.phase;
    if (event !== "agent" || p.stream !== "lifecycle" || phase !== "start") return;
    if (typeof p.runId !== "string") return;
    // Only the first run after a yield can be its continuation, whatever it is.
    const continues = continuing.delete(p.sessionKey) && !sent.has(p.runId);
    if (continues) remember(announced, p.runId);
    else announce(p.sessionKey, p.runId);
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
      if (error instanceof Error && error.message === "not_configured") return;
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
  const pointed = new Map<string, { settled: boolean; kind?: string }>();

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

  /** Runs the agent started while this device wasn't listening: going now, or written since the chat last ended. */
  async function catchUpSessions(g: Gateway): Promise<void> {
    const caught = new Set(fresh);
    const delivered = new Map(pointed);
    const started = new Set<string>();
    const { sessions = [] } = await g.client.request<{ sessions?: Record<string, unknown>[] }>(
      "sessions.list",
      { limit: 200 },
    );
    // A session past the list's first page is read by its key.
    const listed = new Set(sessions.map((row) => String(row.key)));
    for (const key of delivered.keys()) if (!listed.has(key)) sessions.push({ key });
    let names: Map<string, string> | undefined;
    for (const row of sessions) {
      const key = String(row.key);
      const watched = watching?.sessions.get(key);
      if (watched === undefined && !delivered.has(key)) continue;
      const active = (row.activeRunIds as string[] | undefined) ?? [];
      // A job's result written into a chat moves its updatedAt only, not its lastActivityAt.
      const activity = Math.max(Number(row.lastActivityAt) || 0, Number(row.updatedAt) || 0);
      const cursor = watched === undefined ? undefined : watching?.cursors.get(key);
      const since =
        watched === undefined ? Date.now() - DELIVERED_BACKLOG_MS : fresh.has(key) ? 0 : watched;
      const backlog = Date.now() - DELIVERED_BACKLOG_MS;
      const quiet = active.length === 0 && activity <= since;
      if (cursor !== undefined && active.length === 0 && readAt.get(key) === activity) continue;
      // A chat first read with nothing new, nor anything lately to have missed, only needs where it's up to.
      const startOnly =
        watched !== undefined && cursor === undefined && quiet && activity <= backlog;
      const read = g.client.request<{
        sessionId?: string;
        messages?: Record<string, unknown>[];
        sessionInfo?: { activeRunIds?: string[] };
      }>("chat.history", { sessionKey: key, limit: startOnly ? 1 : 200 });
      // A session pointed at that the gateway doesn't have (yet) leaves the others to be read.
      const history = watched === undefined ? await read.catch(() => null) : await read;
      if (!history) continue;
      const rows = history.messages ?? [];
      // A session read by its key, past the list's first page, says what runs in it here.
      const going = [...new Set([...active, ...(history.sessionInfo?.activeRunIds ?? [])])];
      readAt.set(key, activity);
      const at = cursorOf(history.sessionId, rows);
      if (watched !== undefined && at && at !== cursor) watching?.read?.(key, at);
      if (startOnly) continue;
      let runs: string[];
      if (cursor !== undefined)
        runs = newRuns(lastRun, key, rows, rowsAfter(rows, cursor, history.sessionId), going);
      else {
        runs = agentRunsSince(rows, since, going);
        // A chat read for the first time catches up on what was delivered to it while it was missed.
        for (const id of deliveredSince(rows, backlog)) if (!runs.includes(id)) runs.push(id);
        const pointer = delivered.get(key);
        // A push was tapped for this session: for Finished taps include the latest completed run
        // even if an earlier delivery is already present; otherwise fall back to its last run once
        // the delayed pass has given a new delivery time to land.
        if (watched === undefined && pointer?.kind) {
          const last =
            pointer.kind === "finished"
              ? (lastShownRun(rows, { deliveries: false, active: going }) ??
                lastShownRun(rows, { active: going }))
              : runs.length === 0 && pointer.settled
                ? lastShownRun(rows, { active: going })
                : undefined;
          if (last && !runs.includes(last)) runs.push(last);
          // The chat follows one run at a time: what finished first, not behind a run still going
          // (one whose continuation is going counts).
          if (pointer.kind === "finished") {
            const chained = new Set(
              runChains(rows)
                .filter((c) => c.some((m) => going.includes(String(runOf(m)))))
                .flatMap((c) => c.map((m) => String(runOf(m)))),
            );
            const isGoing = (id: string) => going.includes(id) || chained.has(id);
            runs = [...runs.filter((id) => !isGoing(id)), ...runs.filter(isGoing)];
          }
        }
        lastRun.set(
          key,
          rows.findLast((m) => runOf(m) !== undefined && !isDelivery(m)),
        );
      }
      if (runs.length > 0) names ??= await agentNames(g);
      if (runs.length > 0) started.add(key);
      for (const id of runs) {
        const at = deliveredAt(rows, id);
        const delivery = await deliveryOf(g, rows, id, names?.get(agentOf(key)));
        // A chat a delivery starts is named for the automation that sent it, and when.
        const title =
          watched !== undefined
            ? undefined
            : (delivery?.kind === "automation" && delivery.name
                ? `${delivery.name} · ${shortDate(at ?? Date.now())}`
                : undefined) ||
              sessionTitle(row) ||
              names?.get(agentOf(key));
        announce(key, id, { title, deliveredAt: at, delivery });
      }
    }
    for (const key of caught) fresh.delete(key);
    for (const [key, entry] of delivered)
      if (entry.settled || started.has(key)) pointed.delete(key);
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

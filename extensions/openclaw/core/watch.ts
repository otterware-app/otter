import {
  cronJobOf,
  decodeRow,
  isRequest,
  optionalString,
  ownValue,
  rowSchema,
  sendKeyOf,
} from "./rows.ts";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { readableItems } from "@otter/shared/schema";
import * as Semaphore from "effect/Semaphore";
import * as Schedule from "effect/Schedule";
import { read, readChatHistory, readSessions, type Gateway } from "./gateway.ts";

import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import type * as Fiber from "effect/Fiber";
import { logger, type AgentContext, type AgentRun } from "@otter/core/extension-kit";
import { ownsRun, AGENT_RUN, type Turn } from "./run-state.ts";
import {
  remember,
  type Watching,
  CHANGE_SETTLE_MS,
  DELIVERED_BACKLOG_MS,
  cursorOf,
  lastRunIn,
  newRuns,
  rowsAfter,
  agentRunsSince,
  deliveredSince,
  type Pointer,
  tappedRuns,
  DELIVERY_WRITTEN_MS,
} from "./deliveries.ts";
import { createBackground } from "./background.ts";
import { openClawMessageText } from "./openclaw-stream.ts";
import { copiedRun, isDelivery, isNotice, runOf, transcript } from "./transcript.ts";
import {
  agentNames,
  deliveredAt,
  agentOf,
  isOtterChat,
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
  onlyNeedsCursor: boolean;
}

const isQuiet = ({ active, changedAt, since, backlog }: Reading): boolean =>
  active.length === 0 && changedAt <= since && changedAt <= backlog;

/** A chat an agent opened (`chat:new`): one started from a device says who created it. */
const openedByAgent = (row: Record<string, unknown>): boolean =>
  isOtterChat(String(row.key)) &&
  row.createdVia === "channel" &&
  !row.createdActor &&
  row.archived !== true;

const automationTitle = (delivery: AgentRun["delivery"], at: number): string | undefined =>
  delivery?.kind === "automation" && delivery.name
    ? `${delivery.name} · ${shortDate(at)}`
    : undefined;

const decodeActive = S.decodeUnknownSync(
  readableItems(S.String).pipe(S.catchDecoding(() => Effect.succeed(Option.some([])))),
);

const decodeOrigin = S.decodeUnknownOption(
  S.Struct({ jobId: optionalString, sessionKey: optionalString }),
);

const readJob = read(
  S.Struct({
    name: S.optional(S.Unknown),
    schedule: S.optional(rowSchema).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
  }),
);

/** What an agent's message opens with, which names the chat it starts. */
const openingLine = (rows: Record<string, unknown>[], runId: string): string | undefined =>
  openClawMessageText(rows.find((m) => runOf(m) === runId))
    .split("\n")
    .map((line) => line.replace(/^#+\s+|\*\*|`/g, "").trim())
    .find(Boolean);

/** Whether a delivery is a copy of what a run of this chat said, which that run shows. */
function repeatsReply(rows: Record<string, unknown>[], runId: string, sessionKey: string) {
  const row = rows.find((m) => runOf(m) === runId);
  const run = row && isDelivery(row) ? copiedRun(row) : undefined;
  if (!row || !run) return false;
  const text = openClawMessageText(row).trim();
  return transcript(
    rows.filter((m) => runOf(m) === run),
    sessionKey,
  ).some((said) => said.role === "assistant" && said.text.trim() === text);
}

export function createWatcher(
  { connection, activity, turns, listeners, closeListeners }: Session,
  { chatDeleted }: Pick<AgentContext, "chatDeleted">,
) {
  const { gateway } = connection;

  let watching: Watching | null = null;

  let watchedClient: Gateway["client"] | null = null;

  const background = createBackground(
    { connection, activity },
    (sessionKey) => watching?.sessions.has(sessionKey) === true,
    (work) => watching?.background?.(work),
  );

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
    const phase = Option.getOrUndefined(decodeRow(payload.data))?.phase;
    if (phase === "end" || phase === "error") going.delete(runId);
    if (phase !== "start") return;
    remember(going, runId);
    const continuesYield = continuing.delete(sessionKey) && !sent.has(runId);
    if (continuesYield) remember(announced, runId);
    else announce(sessionKey, runId);
  }

  function onMessage(sessionKey: string, payload: Record<string, unknown>): void {
    const row = Option.getOrUndefined(decodeRow(payload.message));
    const requested = row !== undefined && isRequest(row);
    const key = row?.role === "user" || requested ? sendKeyOf(row) : undefined;
    if (!key) return;
    if (!requested) remember(sent, key);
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
    "sessions.processes.changed": background.changed,
  };

  listeners.add(({ event, payload: received }) => {
    const payload = received ?? {};
    const { sessionKey } = payload;
    if (typeof sessionKey !== "string" || !watching) return;
    if (!watching.sessions.has(sessionKey)) {
      if (event === "sessions.changed" && isOtterChat(sessionKey)) catchUpSoon();
      return;
    }
    ownValue(eventHandlers, event)?.(sessionKey, payload);
  });

  closeListeners.add((client) => {
    background.lost(client);
    if (client !== watchedClient) return;
    watchedClient = null;
    scheduleWatch(RECONNECT_DELAYS_MS[0]);
  });

  function scheduleWatch(delay: number): void {
    if (activity.closed || !watching) return;
    rewatch?.interruptUnsafe();
    rewatchPending = delay > 0;
    rewatch = activity.run(
      ensureWatching.pipe(
        Effect.retry({
          schedule: Schedule.forever.pipe(
            Schedule.addDelay(({ attempt }) =>
              Effect.succeed(Math.min((delay || 500) * 2 ** attempt, 60000)),
            ),
          ),
          while: () => {
            if (!watching) return false;
            rewatchPending = true;
            logger.info("agent", "openclaw watch failed");
            return true;
          },
        }),
        (work) => (delay ? work.pipe(Effect.delay(delay)) : work),
        Effect.ignore,
      ),
    );
  }
  const ensureWatching = Effect.gen(function* () {
    rewatchPending = false;
    if (!watching) return;
    const g = yield* gateway(watching.settings).pipe(
      Effect.catchTag("NotConfigured", () => Effect.succeed(null)),
    );
    if (!g) return;
    if (
      activity.closed ||
      !watching ||
      connection.current?.client !== g.client ||
      g.client === watchedClient
    )
      return;
    yield* g.client.request("sessions.subscribe", {});
    if (connection.current?.client !== g.client)
      return yield* Effect.fail(new Error("connection lost"));
    continuing.clear();
    yield* catchUpSessions(g);
    if (connection.current?.client !== g.client)
      return yield* Effect.fail(new Error("connection lost"));
    if (watching) watchedClient = g.client;
  });

  /**
   * Chats to catch up on whatever their last activity, from their last message
   * on (one just watched, or whose turn was just picked up again), until a catch-up gets through.
   */
  const fresh = new Set<string>();

  /**
   * Sessions the gateway delivered to that no chat here watches (a job that runs in a session of
   * its own, a push tapped for a session with no chat here yet, or one an agent opened): caught up
   * on like the agent's Otter session, so they start a chat. True once what was delivered has had time to be written:
   * then the session's last run starts the chat even when nothing in it is new, and the pointer goes.
   */
  const pointed = new Map<string, Pointer>();

  function catchUpNow(): void {
    if (!watching) return;
    if (!watchedClient) return scheduleWatch(0);
    const current = connection.current;
    if (!current) return;
    activity.run(
      current.ready.pipe(
        Effect.flatMap(catchUpSessions),
        Effect.catch(() =>
          Effect.sync(() => {
            if (current !== connection.current) return;
            watchedClient = null;
            scheduleWatch(RECONNECT_DELAYS_MS[0]);
          }),
        ),
      ),
    );
  }

  let catchingUp: Fiber.Fiber<void> | undefined;

  /** Once a burst of changes settles. */
  function catchUpSoon(): void {
    catchingUp?.interruptUnsafe();
    catchingUp = activity.after(CHANGE_SETTLE_MS, catchUpNow);
  }

  function readingOf(row: Record<string, unknown>, key: string, now: number): Reading {
    const watchedSince = watching?.sessions.get(key);
    const backlog = now - DELIVERED_BACKLOG_MS;
    const common = {
      key,
      backlog,
      active: decodeActive(row.activeRunIds),
      changedAt: Math.max(Number(row.lastActivityAt) || 0, Number(row.updatedAt) || 0),
    };
    if (watchedSince === undefined)
      return { ...common, isWatched: false, cursor: undefined, since: backlog };
    const cursor = watching?.cursors.get(key);
    return { ...common, isWatched: true, cursor, since: fresh.has(key) ? 0 : watchedSince };
  }

  const isUnchanged = ({ key, cursor, active, changedAt }: Reading): boolean =>
    cursor !== undefined && active.length === 0 && readAt.get(key) === changedAt;

  const readHistory = Effect.fnUntraced(function* (
    g: Gateway,
    { key, isWatched }: Reading,
    limit: number,
  ) {
    const history = g.client
      .request("chat.history", { sessionKey: key, limit })
      .pipe(readChatHistory);
    return yield* isWatched ? history : history.pipe(Effect.catch(() => Effect.succeed(null)));
  });

  const readRows = Effect.fnUntraced(function* (
    g: Gateway,
    reading: Reading,
  ): Effect.fn.Return<ReadRows | null, Error> {
    const { isWatched, cursor } = reading;
    const onlyNeedsCursor = isWatched && cursor === undefined && isQuiet(reading);
    const history = yield* readHistory(g, reading, onlyNeedsCursor ? 1 : 200);
    if (!history || connection.current?.client !== g.client) return null;
    const { sessionId, messages, sessionInfo } = history;
    const rows = messages ?? [];
    const active = [...new Set([...reading.active, ...(sessionInfo?.activeRunIds ?? [])])];
    return { sessionId, rows, active, onlyNeedsCursor };
  });

  function unseenRuns(
    { key, isWatched, cursor, since, backlog }: Reading,
    { sessionId, rows, active }: ReadRows,
    pointer: Pointer | undefined,
  ): string[] {
    if (cursor !== undefined)
      return newRuns(lastRun, key, rows, rowsAfter(rows, cursor, sessionId), active);
    lastRun.set(key, lastRunIn(rows));
    const missed = [
      ...new Set([...agentRunsSince(rows, since, active), ...deliveredSince(rows, backlog)]),
    ];
    return !isWatched && pointer?.kind ? tappedRuns(missed, rows, active, pointer) : missed;
  }

  /**
   * Chats an agent opened lately that aren't here: the pointer to one is sent once, to the devices
   * connected then, and what an agent says in the chat it's in sends none. One deleted stays so.
   */
  const openedChats = Effect.fnUntraced(function* (
    sessions: Record<string, unknown>[],
  ): Effect.fn.Return<[string, Pointer][], Error> {
    const now = yield* Clock.currentTimeMillis;
    const found: [string, Pointer][] = [];
    for (const row of sessions) {
      const key = String(row.key);
      const { isWatched, backlog, changedAt } = readingOf(row, key, now);
      if (isWatched || pointed.has(key) || readAt.get(key) === changedAt) continue;
      if (!openedByAgent(row) || !(Number(row.createdAt) > backlog)) continue;
      if (!(yield* chatDeleted(key))) found.push([key, { settled: true }]);
    }
    return found;
  });

  const sessionsToCatchUp = Effect.fnUntraced(function* (
    g: Gateway,
    delivered: Map<string, Pointer>,
  ): Effect.fn.Return<Record<string, unknown>[], Error> {
    const listing = background.begin();
    const { sessions } = yield* g.client
      .request("sessions.list", { limit: 200 })
      .pipe(readSessions);
    background.sync(g, sessions, listing);
    for (const [key, pointer] of yield* openedChats(sessions)) {
      pointed.set(key, pointer);
      delivered.set(key, pointer);
    }
    const listed = new Set(sessions.map((row) => String(row.key)));
    const unlisted = [...delivered.keys()].filter((key) => !listed.has(key));
    return [...sessions, ...unlisted.map((key) => ({ key }))];
  });

  const announceRuns = Effect.fnUntraced(function* (
    g: Gateway,
    { key, isWatched }: Reading,
    session: Record<string, unknown>,
    rows: Record<string, unknown>[],
    runs: string[],
    names: Map<string, string>,
    version: number,
  ): Effect.fn.Return<void, Error> {
    const agent = names.get(agentOf(key));
    for (const id of runs) {
      const at = deliveredAt(rows, id);
      const delivery = yield* deliveryOf(g, rows, id, key, names);
      if (connection.version !== version) return;
      if (repeatsReply(rows, id, key)) continue;
      const title = isWatched
        ? undefined
        : ((session.isMain
            ? undefined
            : automationTitle(delivery, at ?? (yield* Clock.currentTimeMillis))) ??
          sessionTitle(session) ??
          (delivery?.kind === "message" ? openingLine(rows, id) : undefined) ??
          agent);
      const isQuiet = session.isMain === true && isNotice(rows.find((m) => runOf(m) === id));
      announce(key, id, {
        title,
        deliveredAt: at,
        delivery: isQuiet ? { kind: "message", quiet: true } : delivery,
      });
    }
  });

  const catchUpLock = Semaphore.makeUnsafe(1);
  const catchUpSessions = Effect.fnUntraced(function* (g: Gateway): Effect.fn.Return<void, Error> {
    const { version } = connection;
    const caught = new Set(fresh);
    const delivered = new Map(pointed);
    const started = new Set<string>();
    let names: Map<string, string> | undefined;
    for (const row of yield* sessionsToCatchUp(g, delivered)) {
      const key = String(row.key);
      const reading = readingOf(row, key, yield* Clock.currentTimeMillis);
      if ((!reading.isWatched && !delivered.has(key)) || isUnchanged(reading)) continue;
      const read = yield* readRows(g, reading);
      if (!read) continue;
      const runs = read.onlyNeedsCursor ? [] : unseenRuns(reading, read, delivered.get(key));
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const ownTitle = row.isMain === true ? sessionTitle(row) : undefined;
          // Before its runs, whose notifications say it.
          if (ownTitle && reading.cursor) watching?.read?.(key, reading.cursor, ownTitle);
          if (runs.length > 0) {
            names ??= yield* agentNames(g);
            started.add(key);
            yield* announceRuns(g, reading, row, read.rows, runs, names, version);
          }
          if (connection.version !== version) return;
          readAt.set(key, reading.changedAt);
          const readTo = cursorOf(read.sessionId, read.rows);
          if (reading.isWatched && readTo && readTo !== reading.cursor)
            watching?.read?.(key, readTo, ...(ownTitle ? [ownTitle] : []));
        }),
      );
    }
    if (connection.current?.client !== g.client) return;
    for (const key of caught) fresh.delete(key);
    forgetPointers(delivered, started);
  }, catchUpLock.withPermits(1));

  function forgetPointers(read: Map<string, Pointer>, started: Set<string>): void {
    for (const [key, { settled }] of read) if (settled || started.has(key)) pointed.delete(key);
  }

  /** The gateway's session timestamp when this device last read it, so an unchanged one isn't read again. */
  const readAt = new Map<string, number>();

  /** The last row of a run read in each session: what follows it in a later read continues that run. */
  const lastRun = new Map<string, Record<string, unknown> | undefined>();

  /** The gateway's automations, by id: a finished one-shot is gone, so null. */
  const jobs = new Map<string, Effect.Effect<Job>>();

  const jobOf = Effect.fnUntraced(function* (g: Gateway, id: string) {
    const cached = jobs.get(id);
    if (cached) return yield* cached;
    const job = yield* Effect.cached(
      g.client
        .request("cron.get", { id })
        .pipe(readJob)
        .pipe(
          Effect.map((found) => ({
            ...(typeof found.name === "string" && found.name ? { name: found.name } : {}),
            ...(found.schedule ? { schedule: scheduleText(found.schedule) } : {}),
          })),
          Effect.catch(() => Effect.succeed(null)),
        ),
    );
    jobs.set(id, job);
    // A job's name or schedule can change: read it again before long.
    activity.after(JOB_CACHE_MS, () => jobs.delete(id));
    return yield* job;
  });

  /**
   * What a delivery is: a scheduled task's result, only when the gateway says the scheduler wrote it,
   * or a message an agent sent. The model on the row names neither: `automation-result` is on both.
   * Nothing for a run.
   */
  const deliveryOf = Effect.fnUntraced(function* (
    g: Gateway,
    rows: Record<string, unknown>[],
    runId: string,
    sessionKey: string,
    names: Map<string, string>,
  ): Effect.fn.Return<AgentRun["delivery"], Error> {
    if (!runId.startsWith("delivery:")) return undefined;
    const row = rows.find((m) => runOf(m) === runId);
    const origin = Option.getOrUndefined(decodeOrigin(row?.openclawAutomation));
    const jobId = origin?.jobId ?? cronJobOf(origin?.sessionKey);
    if (jobId) return { kind: "automation", jobId, ...(yield* jobOf(g, jobId)) };
    if (row?.model === "automation-result") {
      const source = origin?.sessionKey;
      const from = source && names.get(agentOf(source));
      return { kind: "message", ...(from && { from }), ...(source && { sessionId: source }) };
    }
    // The message tool's copy of a reply a turn of this chat sent (`<run>:message-tool:…`): its answer.
    const sender = copiedRun(row);
    if (sender && rows.some((m) => runOf(m) === sender)) return undefined;
    const agent = names.get(agentOf(sessionKey));
    return { kind: "message", ...(agent && { from: agent }) };
  });
  const methods: Methods<"watch" | "delivered"> = {
    watch(settings, sessions, started, read, tellBackground) {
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
      watching = { settings, sessions: next, cursors, started, read, background: tellBackground };
      background.tell();
      if (fresh.size > 0 && watchedClient) catchUpNow();
      else if (!watchedClient) scheduleWatch(0);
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
    background.close();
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

import type { BackgroundWork } from "@otter/contracts/agent-provider";
import { logger } from "@otter/core/extension-kit";
import { readableItems } from "@otter/shared/schema";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { CHANGE_SETTLE_MS } from "./deliveries.ts";
import { read, readChatHistory, readSessions, type Gateway } from "./gateway.ts";
import { decodeRow, optionalBoolean, rowList, stringOf } from "./rows.ts";
import type { Session } from "./session.ts";

const PROCESSES_LIST = "sessions.processes.list";

/** The gateway drops its change events for a slow client, so what's pending is read again. */
export const RECHECK_MS = 60_000;

/** A process's `tail` (its output) is left out, so it goes no further than the socket. */
const processSchema = S.Struct({
  instanceId: S.String,
  name: S.String,
  status: S.String,
  startedAt: S.Finite,
});
type Process = typeof processSchema.Type;

const readProcesses = read(
  S.Struct({ processes: readableItems(processSchema), truncated: optionalBoolean }),
);

/** OpenClaw's shell tool, under the name each of its runtimes gives it. */
const SHELL_TOOLS = new Set(["exec", "gateway_exec", "sandbox_exec"]);

const decodeParts = S.decodeUnknownOption(rowList);

/** The titles the agent gave its commands. */
function commandTitles(rows: readonly Record<string, unknown>[]): Set<string> {
  const titles = rows.flatMap((row) => {
    if (row.role !== "assistant") return [];
    return Option.getOrElse(decodeParts(row.content), () => []).flatMap((part) => {
      if (part.type !== "toolCall" || !SHELL_TOOLS.has(String(part.name))) return [];
      const args = Option.getOrUndefined(decodeRow(part.arguments));
      const title = stringOf(args?.command) === undefined ? undefined : stringOf(args?.title);
      return title ? [title.trim()] : [];
    });
  });
  return new Set(titles);
}

/** A process's name is cut at this length. */
const NAME_MAX = 160;

/**
 * The name when it's the title the agent gave the command. Untitled, the gateway makes one from
 * the command itself, and doesn't say which it is.
 */
function titleOf(process: string, titles: Set<string>): string | undefined {
  const name = process.trim();
  const known =
    titles.has(name) ||
    (name.length >= NAME_MAX - 1 && [...titles].some((title) => title.startsWith(name)));
  return known ? name : undefined;
}

type Listing = { order: number; hinted: string[] };

/**
 * The commands each watched session left running, as the gateway last said: read when it says
 * something changed, and again while any run. Nothing while the gateway can't be reached.
 */
export function createBackground(
  { connection, activity }: Pick<Session, "connection" | "activity">,
  watched: (sessionKey: string) => boolean,
  publish: (work: BackgroundWork[]) => void,
) {
  let known: BackgroundWork[] = [];
  let knownFrom: Gateway["client"] | null = null;
  let listings = 0;
  let applied = 0;
  /** Sessions said to have changed, to ask for even where the list doesn't reach. */
  const hinted = new Set<string>();
  /** Sessions whose last read failed: what they ran stands for one more, and no longer. */
  const missed = new Set<string>();
  /** Titles by process; an untitled one is looked for again once its session has moved on. */
  const titled = new Map<string, { title?: string; at: unknown }>();
  let next: Fiber.Fiber<void> | undefined;

  const isCurrent = (g: Gateway) => connection.current?.client === g.client;

  /** Marks where a `sessions.list` starts: a slower, older one can't replace what a newer one said. */
  const begin = (): Listing => ({ order: ++listings, hinted: [...hinted] });

  const withTitles = Effect.fnUntraced(function* (
    g: Gateway,
    sessionKey: string,
    running: Process[],
    at: unknown,
  ) {
    const unread = running.some(({ instanceId }) => {
      const seen = titled.get(instanceId);
      return !seen || (!seen.title && seen.at !== at);
    });
    if (unread) {
      const rows = yield* g.client.request("chat.history", { sessionKey, limit: 200 }).pipe(
        readChatHistory,
        Effect.map((history) => history.messages ?? []),
        Effect.catch(() => Effect.succeed(null)),
      );
      const titles = rows && commandTitles(rows);
      if (titles)
        for (const { instanceId, name } of running)
          if (!titled.get(instanceId)?.title)
            titled.set(instanceId, { title: titleOf(name, titles), at });
    }
    return running.map(({ instanceId, startedAt }) => {
      const title = titled.get(instanceId)?.title;
      return { id: instanceId, ...(title && { title }), startedAt };
    });
  });

  const workOf = Effect.fnUntraced(function* (
    g: Gateway,
    sessionId: string,
    row: Record<string, unknown> | undefined,
  ): Effect.fn.Return<BackgroundWork | null> {
    const count = Number(row?.backgroundProcessCount) || 0;
    if (row && count <= 0) return null;
    const waiting = row
      ? row.waitingForBackgroundProcess === true
      : known.some((work) => work.sessionId === sessionId && work.waiting);
    const answer = g.methods.includes(PROCESSES_LIST)
      ? yield* Effect.result(
          g.client.request(PROCESSES_LIST, { key: sessionId }).pipe(readProcesses),
        )
      : null;
    if (answer?._tag === "Failure" && !missed.has(sessionId)) {
      missed.add(sessionId);
      const before = known.find((work) => work.sessionId === sessionId);
      if (before && (!row || before.commands.length === count)) return { ...before, waiting };
    } else missed.delete(sessionId);
    const listed = answer?._tag === "Success" ? answer.success : null;
    const running = (listed?.processes ?? [])
      .filter((process) => process.status === "running")
      .sort((a, b) => a.startedAt - b.startedAt);
    const commands: BackgroundWork["commands"] = yield* withTitles(
      g,
      sessionId,
      running,
      row?.updatedAt,
    );
    // Too much output to list them all, or a gateway that only counts them.
    if (!listed || listed.truncated)
      while (commands.length < count) commands.push({ id: `${commands.length}` });
    return commands.length > 0 ? { sessionId, waiting, commands } : null;
  });

  function set(work: BackgroundWork[], from: Gateway["client"] | null): void {
    const changed = JSON.stringify(work) !== JSON.stringify(known);
    known = work;
    knownFrom = from;
    const running = new Set(work.flatMap(({ commands }) => commands.map(({ id }) => id)));
    for (const id of titled.keys()) if (!running.has(id)) titled.delete(id);
    if (changed) publish(work);
    recheck();
  }

  const sync = Effect.fnUntraced(function* (
    g: Gateway,
    rows: readonly Record<string, unknown>[],
    { order, hinted: asked }: Listing,
  ) {
    const listed = new Map(rows.map((row) => [String(row.key), row]));
    const counted = rows.flatMap((row) => (row.backgroundProcessCount ? [String(row.key)] : []));
    const unlisted = [...known.map(({ sessionId }) => sessionId), ...asked].filter(
      (key) => !listed.has(key),
    );
    const keys = [...new Set([...counted, ...unlisted])].filter(watched);
    const work = yield* Effect.forEach(keys, (key) => workOf(g, key, listed.get(key)), {
      concurrency: 4,
    });
    if (!isCurrent(g) || order < applied) return;
    applied = order;
    for (const key of asked) if (!missed.has(key)) hinted.delete(key);
    for (const key of keys) if (missed.has(key)) hinted.add(key);
    set(
      work.filter((each) => each !== null),
      g.client,
    );
  });

  const refresh = Effect.gen(function* () {
    const g = connection.current ? yield* connection.current.ready : null;
    if (!g) return;
    const listing = begin();
    const { sessions } = yield* g.client
      .request("sessions.list", { limit: 200 })
      .pipe(readSessions);
    yield* sync(g, sessions, listing);
  }).pipe(
    Effect.catch(() =>
      Effect.sync(() => {
        logger.info("agent", "openclaw background work not read");
        recheck();
      }),
    ),
  );

  function refreshAfter(ms: number): void {
    next?.interruptUnsafe();
    next = activity.after(ms, () => {
      next = undefined;
      activity.run(refresh);
    });
  }

  function recheck(): void {
    if (!next && (known.length > 0 || hinted.size > 0)) refreshAfter(RECHECK_MS);
  }

  return {
    begin,
    /** With the rows of a list `begin` marked the start of. */
    sync: (g: Gateway, rows: readonly Record<string, unknown>[], listing: Listing) =>
      void activity.run(sync(g, rows, listing)),
    changed(sessionKey: string) {
      hinted.add(sessionKey);
      refreshAfter(CHANGE_SETTLE_MS);
    },
    /** What's known, for who starts watching after it was. */
    tell: () => publish(known.filter(({ sessionId }) => watched(sessionId))),
    lost(client: Gateway["client"]) {
      if (client === knownFrom) set([], null);
    },
    close() {
      next?.interruptUnsafe();
      known = [];
      hinted.clear();
      missed.clear();
      titled.clear();
    },
  };
}

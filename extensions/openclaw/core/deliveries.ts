import type { BackgroundWork } from "@otter/contracts/agent-provider";
import { type AgentRun } from "@otter/core/extension-kit";
import { type OpenClawSettings } from "./settings.ts";
import { runOf, isDelivery, transcript } from "./transcript.ts";
import { runChains, waitingOnYield } from "./run-state.ts";
import { isRequest, isYours, sendKeyOf } from "./rows.ts";

/** How far back a device that has no chat yet for a session the gateway delivered to shows what it delivered. */
export const DELIVERED_BACKLOG_MS = 24 * 60 * 60 * 1000;

export const DELIVERY_WRITTEN_MS = 3000;

/** How long a watched chat's changes settle before it's caught up on. */
export const CHANGE_SETTLE_MS = 1000;

export type Watching = {
  settings: OpenClawSettings;
  sessions: Map<string, number>;
  /** Where each chat's session was last read up to (`cursorOf`). */
  cursors: Map<string, string>;
  started: (run: AgentRun) => void;
  read?: (sessionKey: string, cursor: string, title?: string) => void;
  background?: (work: BackgroundWork[]) => void;
};

/** Keeps the latest ids only: the app runs for weeks. */
export function remember(ids: Set<string>, id: string): void {
  ids.add(id);
  if (ids.size > 5_000) ids.delete(ids.values().next().value!);
}

const seqOf = (m: Record<string, unknown>) =>
  Number((m.__openclaw as { seq?: unknown } | undefined)?.seq);

/**
 * Where a session is read up to: its transcript (a reset starts another) and the last row's
 * number in it, as the gateway numbers them.
 */
export function cursorOf(
  sessionId: string | undefined,
  rows: Record<string, unknown>[],
): string | undefined {
  const seq = rows.map(seqOf).findLast(Number.isFinite);
  return sessionId && seq !== undefined ? `${sessionId}:${seq}` : undefined;
}

/** The rows written after `cursor`: all of them in a transcript other than the one it was in. */
export function rowsAfter(
  rows: Record<string, unknown>[],
  cursor: string,
  sessionId: string | undefined,
): Record<string, unknown>[] {
  const split = cursor.lastIndexOf(":");
  if (cursor.slice(0, split) !== sessionId) return rows;
  const seq = Number(cursor.slice(split + 1));
  return rows.slice(rows.findLastIndex((m) => seqOf(m) <= seq) + 1);
}

/** The last row a run wrote: not what it was asked, which says nothing of whether it has started. */
export const lastRunIn = (rows: Record<string, unknown>[]) =>
  rows.findLast((m) => runOf(m) !== undefined && !isDelivery(m) && !isRequest(m));

/**
 * The runs in what was written to a session since it was last read that no message started:
 * what was delivered (wherever it falls), and runs of the agent's own after the last message.
 * A run whose start was read before continues it.
 */
export function newRuns(
  lastRun: Map<string, Record<string, unknown> | undefined>,
  sessionKey: string,
  history: Record<string, unknown>[],
  rows: Record<string, unknown>[],
  active: string[] = [],
): string[] {
  const before = lastRun.get(sessionKey);
  const continued = before ? runOf(before) : undefined;
  if (rows.length > 0) lastRun.set(sessionKey, lastRunIn(rows) ?? before);
  // A continuation can be after the cursor while the yield that started it is before it.
  const chains = runChains(history);
  const continuations = new Set<string>();
  for (const chain of chains) {
    const ids = chain.map(runOf).filter((id): id is string => typeof id === "string");
    for (const id of ids) if (id !== ids[0]) continuations.add(id);
  }
  const last = chains.findLast((chain) => !isDelivery(chain[0]));
  if (last && waitingOnYield(last)) {
    const written = new Set(history.map(runOf));
    for (const id of active) if (!written.has(id)) continuations.add(id);
  }
  const runs = agentRunsSince(rows, 0, active).filter(
    (id) => id !== continued && !continuations.has(id),
  );
  for (const id of deliveredSince(rows, 0)) if (!runs.includes(id)) runs.push(id);
  return runs;
}

/** Deliveries written after `since`. */
export function deliveredSince(rows: Record<string, unknown>[], since: number): string[] {
  return rows.flatMap((m) => {
    if (!isDelivery(m) || !transcript([m]).some((t) => t.role === "assistant")) return [];
    const at = Number((m.__openclaw as { recordTimestampMs?: unknown })?.recordTimestampMs);
    return at > since ? [String(runOf(m))] : [];
  });
}

/**
 * The last run that shows something and has ended (runs still going are followed on their own), or
 * delivery when `deliveries` is true.
 */
export function lastShownRun(
  rows: Record<string, unknown>[],
  { deliveries = true, active = [] }: { deliveries?: boolean; active?: string[] } = {},
): string | undefined {
  const going = new Set(active);
  const chain = runChains(rows).findLast(
    (c) =>
      (deliveries || !c.every(isDelivery)) &&
      !c.some((m) => going.has(String(runOf(m)))) &&
      transcript(c).some((m) => m.role === "assistant"),
  );
  return chain?.map(runOf).find((id): id is string => typeof id === "string");
}

export type Pointer = { settled: boolean; kind?: string };

function goingRunsLast(
  runs: string[],
  rows: Record<string, unknown>[],
  active: string[],
): string[] {
  const goingChains = runChains(rows).filter((chain) =>
    chain.some((row) => active.includes(String(runOf(row)))),
  );
  const going = new Set([...active, ...goingChains.flat().map((row) => String(runOf(row)))]);
  return [...runs.filter((id) => !going.has(id)), ...runs.filter((id) => going.has(id))];
}

export function tappedRuns(
  runs: string[],
  rows: Record<string, unknown>[],
  active: string[],
  { kind, settled }: Pointer,
): string[] {
  if (kind !== "finished") {
    const fallback = runs.length === 0 && settled ? lastShownRun(rows, { active }) : undefined;
    return fallback ? [fallback] : runs;
  }
  const finished =
    lastShownRun(rows, { deliveries: false, active }) ?? lastShownRun(rows, { active });
  const withFinished = finished ? [...new Set([...runs, finished])] : runs;
  return goingRunsLast(withFinished, rows, active);
}

/**
 * Runs the agent started after the last message sent to the session (not that
 * message's run or its continuations): those since `since` that have something
 * to show, and those going now, written or not.
 */
export function agentRunsSince(
  rows: Record<string, unknown>[],
  since: number,
  active: string[] = [],
): string[] {
  const sent = rows.findLastIndex((m) => isYours(m) && sendKeyOf(m));
  const chains = runChains(rows.slice(sent + 1));
  const own = sent < 0 ? undefined : sendKeyOf(rows[sent]);
  const written = chains.flatMap((chain) => {
    const run = runOf(chain[0]);
    if (typeof run !== "string" || run === own) return [];
    const at = Number((chain[0].__openclaw as { recordTimestampMs?: unknown })?.recordTimestampMs);
    const shown = transcript(chain).some((m) => m.role === "assistant");
    const going = chain.some((m) => active.includes(runOf(m) as string));
    return going || (at > since && shown) ? [run] : [];
  });
  const known = new Set(rows.map(runOf));
  const lastRun = chains.findLast((chain) => !isDelivery(chain[0]));
  const continuing = lastRun !== undefined && waitingOnYield(lastRun);
  const unwritten = active.filter((id) => !known.has(id) && id !== own && !continuing);
  return [...written, ...unwritten];
}

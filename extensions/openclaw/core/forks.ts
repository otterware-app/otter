import { type ForkPoint } from "@otter/core/extension-kit";
import { isNonEmptyString, sendKeyOf, TOOL_CALL_PART_TYPES, isYours } from "./rows.ts";

export type SessionForkMetadata = {
  sessionId?: string;
  createdAt?: number;
  forkedFromParent?: boolean;
  parentSessionKey?: string;
  parentSessionId?: string;
  forkSource?: {
    sessionKey?: string;
    sessionId?: string;
    entryId?: string;
  };
};

const finiteNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const rowEntryId = (row: Record<string, unknown>): string | undefined => {
  const id = (row.__openclaw as { id?: unknown } | undefined)?.id ?? row.id;
  return isNonEmptyString(id) ? id : undefined;
};

const rowMessageId = (row: Record<string, unknown>): string | undefined => {
  const meta = row.__openclaw as
    | { messageId?: unknown; transport?: { messageId?: unknown } }
    | undefined;
  const id = meta?.messageId ?? meta?.transport?.messageId ?? row.messageId ?? sendKeyOf(row);
  return isNonEmptyString(id) ? id : undefined;
};

const rowSessionId = (row: Record<string, unknown>): string | undefined => {
  const id = (row.__openclaw as { sessionId?: unknown } | undefined)?.sessionId ?? row.sessionId;
  return isNonEmptyString(id) ? id : undefined;
};

const rowTimestampMs = (row: Record<string, unknown>): number | undefined => {
  const metaTs = finiteNumber(
    (row.__openclaw as { recordTimestampMs?: unknown } | undefined)?.recordTimestampMs,
  );
  if (metaTs !== undefined) return metaTs;
  return finiteNumber(row.timestamp);
};

const isForkMarkerRow = (row: Record<string, unknown>): boolean =>
  (row.__openclaw as { kind?: unknown } | undefined)?.kind === "fork" ||
  row.customType === "openclaw.fork";

const rowToolCallIds = (row: Record<string, unknown>): string[] => {
  const ids: string[] = [];
  if (isNonEmptyString(row.toolCallId)) ids.push(row.toolCallId);
  if (row.role === "assistant" && Array.isArray(row.content)) {
    for (const part of row.content as Record<string, unknown>[]) {
      if (
        typeof part?.type === "string" &&
        TOOL_CALL_PART_TYPES.has(part.type) &&
        isNonEmptyString(part.id)
      ) {
        ids.push(part.id);
      }
    }
  }
  return ids;
};

const areSame = <T>(a: T | undefined, b: T | undefined): boolean => a !== undefined && a === b;

const sameIfBothKnown = <T>(a: T | undefined, b: T | undefined): boolean | undefined =>
  a === undefined || b === undefined ? undefined : a === b;

function rowsShareStrongIdentity(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const callIds = new Set(rowToolCallIds(b));
  return (
    areSame(rowEntryId(a), rowEntryId(b)) ||
    areSame(rowMessageId(a), rowMessageId(b)) ||
    rowToolCallIds(a).some((id) => callIds.has(id)) ||
    areSame(rowTimestampMs(a), rowTimestampMs(b))
  );
}

const rowResultCallId = (row: Record<string, unknown>): string | undefined =>
  isNonEmptyString(row.toolCallId) ? row.toolCallId : undefined;

const rowBrowserTab = (row: Record<string, unknown>): Record<string, unknown> | undefined =>
  (row.details as { browserTab?: Record<string, unknown> } | undefined)?.browserTab;

const isSameTab = (a: Record<string, unknown>, b: Record<string, unknown>): boolean =>
  ["targetId", "profile", "target", "url"].every((field) => a[field] === b[field]);

function hasSameContent(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  try {
    return JSON.stringify(a.content ?? null) === JSON.stringify(b.content ?? null);
  } catch {
    return false;
  }
}

function hasSameToolResultOrContent(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): boolean {
  if ((a.toolName ?? null) !== (b.toolName ?? null)) return false;
  const aTab = rowBrowserTab(a);
  const bTab = rowBrowserTab(b);
  if (aTab && bTab) return isSameTab(aTab, bTab);
  return !aTab && !bTab && hasSameContent(a, b);
}

function rowsMatchForFork(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  if (a.role !== b.role) return false;
  const sameId =
    sameIfBothKnown(rowEntryId(a), rowEntryId(b)) ??
    sameIfBothKnown(rowMessageId(a), rowMessageId(b)) ??
    sameIfBothKnown(rowResultCallId(a), rowResultCallId(b));
  if (sameId !== undefined) return sameId;
  const writtenApart = sameIfBothKnown(rowTimestampMs(a), rowTimestampMs(b)) === false;
  return !writtenApart && hasSameToolResultOrContent(a, b);
}

function forkSourceOf(source: Record<string, unknown>): SessionForkMetadata["forkSource"] {
  const raw = source.forkSource;
  if (!raw || typeof raw !== "object") return undefined;
  const known = Object.entries(raw).filter(
    ([key, value]) =>
      ["sessionKey", "sessionId", "entryId"].includes(key) && isNonEmptyString(value),
  );
  return known.length > 0 ? Object.fromEntries(known) : undefined;
}

export function extractForkMetadata(
  ...sources: Array<Record<string, unknown> | undefined>
): SessionForkMetadata {
  const known = sources.filter((source) => source && typeof source === "object") as Record<
    string,
    unknown
  >[];
  const firstText = (key: string) => known.map((source) => source[key]).find(isNonEmptyString);
  return {
    sessionId: firstText("sessionId"),
    createdAt: known
      .flatMap((source) => [source.createdAt, source.forkedAt])
      .map(finiteNumber)
      .find((at) => at !== undefined),
    forkedFromParent: known.some((source) => source.forkedFromParent === true) || undefined,
    parentSessionKey: firstText("parentSessionKey"),
    parentSessionId: firstText("parentSessionId"),
    forkSource: known.map(forkSourceOf).find(Boolean),
  };
}

export const isForkMetadata = (meta: SessionForkMetadata): boolean =>
  meta.forkedFromParent === true || Boolean(meta.forkSource);

export const forkParentKeyOf = (meta: SessionForkMetadata): string | undefined =>
  meta.forkSource?.sessionKey ?? (meta.forkedFromParent ? meta.parentSessionKey : undefined);

const endOfLast = (
  rows: Record<string, unknown>[],
  matches: (row: Record<string, unknown>) => boolean,
): number => rows.findLastIndex(matches) + 1;

function isFromAnotherSession(row: Record<string, unknown>, meta: SessionForkMetadata): boolean {
  const sessionId = rowSessionId(row);
  if (!sessionId) return false;
  const parentSessionId = meta.forkSource?.sessionId ?? meta.parentSessionId;
  return sessionId === parentSessionId || Boolean(meta.sessionId && sessionId !== meta.sessionId);
}

function isOlderThanFork(row: Record<string, unknown>, { createdAt }: SessionForkMetadata) {
  const at = rowTimestampMs(row);
  return at !== undefined && createdAt !== undefined && at < createdAt;
}

function isProvenOwn(row: Record<string, unknown>, meta: SessionForkMetadata): boolean {
  const at = rowTimestampMs(row);
  const writtenSinceFork = at !== undefined && meta.createdAt !== undefined && at >= meta.createdAt;
  return writtenSinceFork || Boolean(meta.sessionId && rowSessionId(row) === meta.sessionId);
}

function endOfCopiedRun(
  rows: Record<string, unknown>[],
  parentRows: Record<string, unknown>[],
): number {
  for (let from = 0; from < rows.length; from++) {
    const mismatch = parentRows.findIndex(
      (parentRow, i) => from + i >= rows.length || !rowsMatchForFork(rows[from + i], parentRow),
    );
    const copied = mismatch < 0 ? parentRows : parentRows.slice(0, mismatch);
    if (copied.some((parentRow, i) => rowsShareStrongIdentity(rows[from + i], parentRow)))
      return from + copied.length;
  }
  return 0;
}

function endOfRowsSharingIds(
  rows: Record<string, unknown>[],
  parentRows: Record<string, unknown>[],
): number {
  const entryIds = new Set(parentRows.map(rowEntryId));
  const messageIds = new Set(parentRows.map(rowMessageId));
  const callIds = new Set(parentRows.flatMap(rowToolCallIds));
  const isKnown = (ids: Set<string | undefined>, id: string | undefined) =>
    id !== undefined && ids.has(id);
  return endOfLast(
    rows,
    (row) =>
      isKnown(entryIds, rowEntryId(row)) ||
      isKnown(messageIds, rowMessageId(row)) ||
      rowToolCallIds(row).some((id) => callIds.has(id)),
  );
}

export function ownSessionRows(
  rows: Record<string, unknown>[],
  meta?: SessionForkMetadata,
  parentRows: Record<string, unknown>[] = [],
): Record<string, unknown>[] {
  const markerEnd = endOfLast(rows, isForkMarkerRow);
  if (!meta || !isForkMetadata(meta)) return rows.slice(markerEnd);

  const forkEntryId = meta.forkSource?.entryId;
  const forkPointEnd = endOfLast(rows, (row) => areSame(rowEntryId(row), forkEntryId));
  const otherSessionsEnd = Math.max(
    markerEnd,
    forkPointEnd,
    endOfLast(rows, (row) => isFromAnotherSession(row, meta)),
  );
  const copiedRunEnd = endOfCopiedRun(rows, parentRows);
  const sharedIdsEnd = endOfRowsSharingIds(rows, parentRows);
  const start = Math.max(
    otherSessionsEnd,
    copiedRunEnd,
    sharedIdsEnd,
    endOfLast(rows, (row) => isOlderThanFork(row, meta)),
  );

  const boundaryIsCertain =
    markerEnd > 0 || forkPointEnd > 0 || copiedRunEnd > 0 || sharedIdsEnd > otherSessionsEnd;
  if (boundaryIsCertain) return rows.slice(start);
  const firstProvenOwn = rows.findIndex((row, i) => i >= start && isProvenOwn(row, meta));
  return firstProvenOwn < 0 ? [] : rows.slice(firstProvenOwn);
}

/** The entry `sessions.fork` takes for one of your messages. */
export function forkEntry(rows: Record<string, unknown>[], at: ForkPoint): string | undefined {
  const sent = rows.filter(isYours);
  const row =
    (at.requestId && sent.findLast((m) => sendKeyOf(m) === at.requestId)) ||
    sent[sent.length - 1 - at.fromEnd];
  const id = (row?.__openclaw as { id?: unknown } | undefined)?.id;
  return typeof id === "string" ? id : undefined;
}

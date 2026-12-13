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

function rowsShareStrongIdentity(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const aId = rowEntryId(a);
  const bId = rowEntryId(b);
  if (aId && bId && aId === bId) return true;
  const aMsgId = rowMessageId(a);
  const bMsgId = rowMessageId(b);
  if (aMsgId && bMsgId && aMsgId === bMsgId) return true;
  const aCallIds = rowToolCallIds(a);
  if (aCallIds.length > 0) {
    const bCallIds = new Set(rowToolCallIds(b));
    if (aCallIds.some((id) => bCallIds.has(id))) return true;
  }
  const aTs = rowTimestampMs(a);
  const bTs = rowTimestampMs(b);
  return aTs !== undefined && bTs !== undefined && aTs === bTs;
}

function rowsMatchForFork(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  if (a.role !== b.role) return false;
  const aId = rowEntryId(a);
  const bId = rowEntryId(b);
  if (aId && bId) return aId === bId;
  const aMsgId = rowMessageId(a);
  const bMsgId = rowMessageId(b);
  if (aMsgId && bMsgId) return aMsgId === bMsgId;
  if (isNonEmptyString(a.toolCallId) && isNonEmptyString(b.toolCallId)) {
    return a.toolCallId === b.toolCallId;
  }
  const aTs = rowTimestampMs(a);
  const bTs = rowTimestampMs(b);
  if (aTs !== undefined && bTs !== undefined && aTs !== bTs) return false;
  if ((a.toolName ?? null) !== (b.toolName ?? null)) return false;
  const aTab = (a.details as { browserTab?: Record<string, unknown> } | undefined)?.browserTab;
  const bTab = (b.details as { browserTab?: Record<string, unknown> } | undefined)?.browserTab;
  if (aTab || bTab) {
    if (!aTab || !bTab) return false;
    return (
      aTab.targetId === bTab.targetId &&
      aTab.profile === bTab.profile &&
      aTab.target === bTab.target &&
      aTab.url === bTab.url
    );
  }
  try {
    return JSON.stringify(a.content ?? null) === JSON.stringify(b.content ?? null);
  } catch {
    return false;
  }
}

export function extractForkMetadata(
  ...sources: Array<Record<string, unknown> | undefined>
): SessionForkMetadata {
  const meta: SessionForkMetadata = {};
  for (const src of sources) {
    if (!src || typeof src !== "object") continue;
    if (!meta.sessionId && isNonEmptyString(src.sessionId)) meta.sessionId = src.sessionId;
    if (meta.createdAt === undefined) {
      meta.createdAt = finiteNumber(src.createdAt) ?? finiteNumber(src.forkedAt);
    }
    if (src.forkedFromParent === true) meta.forkedFromParent = true;
    if (!meta.parentSessionKey && isNonEmptyString(src.parentSessionKey)) {
      meta.parentSessionKey = src.parentSessionKey;
    }
    if (!meta.parentSessionId && isNonEmptyString(src.parentSessionId)) {
      meta.parentSessionId = src.parentSessionId;
    }
    if (!meta.forkSource && src.forkSource && typeof src.forkSource === "object") {
      const fs = src.forkSource as Record<string, unknown>;
      const forkSource: NonNullable<SessionForkMetadata["forkSource"]> = {
        ...(isNonEmptyString(fs.sessionKey) ? { sessionKey: fs.sessionKey } : {}),
        ...(isNonEmptyString(fs.sessionId) ? { sessionId: fs.sessionId } : {}),
        ...(isNonEmptyString(fs.entryId) ? { entryId: fs.entryId } : {}),
      };
      if (Object.keys(forkSource).length > 0) meta.forkSource = forkSource;
    }
  }
  return meta;
}

export const isForkMetadata = (meta: SessionForkMetadata): boolean =>
  meta.forkedFromParent === true || Boolean(meta.forkSource);

export const forkParentKeyOf = (meta: SessionForkMetadata): string | undefined =>
  meta.forkSource?.sessionKey ?? (meta.forkedFromParent ? meta.parentSessionKey : undefined);

/**
 * Slices a session's transcript to rows written by this session itself, excluding any rows
 * copied from a parent session when the session was forked. For forked sessions, fails closed
 * when no boundary can be established so a fork never inherits control of its parent's live tab.
 */
export function ownSessionRows(
  rows: Record<string, unknown>[],
  meta?: SessionForkMetadata,
  parentRows?: Record<string, unknown>[],
): Record<string, unknown>[] {
  let start = 0;
  let hasExplicitBoundary = false;
  for (let i = 0; i < rows.length; i++) {
    if (isForkMarkerRow(rows[i])) {
      start = i + 1;
      hasExplicitBoundary = true;
    }
  }
  if (!meta || !isForkMetadata(meta)) {
    return start > 0 ? rows.slice(start) : rows;
  }

  const forkEntryId = meta.forkSource?.entryId;
  if (forkEntryId) {
    const idx = rows.findLastIndex((row) => rowEntryId(row) === forkEntryId);
    if (idx >= 0) {
      start = Math.max(start, idx + 1);
      hasExplicitBoundary = true;
    }
  }

  const parentSessionId = meta.forkSource?.sessionId ?? meta.parentSessionId;
  let hasSessionIdEvidence = false;
  if (meta.sessionId || parentSessionId) {
    for (let i = 0; i < rows.length; i++) {
      const sid = rowSessionId(rows[i]);
      if (!sid) continue;
      hasSessionIdEvidence = true;
      if (
        (parentSessionId && sid === parentSessionId) ||
        (meta.sessionId && sid !== meta.sessionId)
      ) {
        start = Math.max(start, i + 1);
      }
    }
  }

  let hasParentBoundary = false;
  if (Array.isArray(parentRows) && parentRows.length > 0) {
    const parentIds = new Set(parentRows.map(rowEntryId).filter((id): id is string => Boolean(id)));
    const parentMessageIds = new Set(
      parentRows.map(rowMessageId).filter((id): id is string => Boolean(id)),
    );
    const parentCallIds = new Set(parentRows.flatMap(rowToolCallIds));
    let prefix = 0;
    while (
      prefix < rows.length &&
      prefix < parentRows.length &&
      rowsMatchForFork(rows[prefix], parentRows[prefix])
    ) {
      prefix += 1;
    }
    const prefixHasStrongMatch =
      prefix > 0 &&
      rows.slice(0, prefix).some((row, idx) => rowsShareStrongIdentity(row, parentRows[idx]));
    if (prefixHasStrongMatch) {
      start = Math.max(start, prefix);
      hasParentBoundary = true;
    } else {
      for (let k = 1; k < rows.length; k++) {
        if (!rowsMatchForFork(rows[k], parentRows[0])) continue;
        let matched = 0;
        while (
          k + matched < rows.length &&
          matched < parentRows.length &&
          rowsMatchForFork(rows[k + matched], parentRows[matched])
        ) {
          matched += 1;
        }
        const hasStrongMatch = rows
          .slice(k, k + matched)
          .some((row, idx) => rowsShareStrongIdentity(row, parentRows[idx]));
        if (hasStrongMatch) {
          start = Math.max(start, k + matched);
          hasParentBoundary = true;
          break;
        }
      }
    }
    for (let i = start; i < rows.length; i++) {
      const id = rowEntryId(rows[i]);
      const msgId = rowMessageId(rows[i]);
      const callIds = rowToolCallIds(rows[i]);
      if (
        (id && parentIds.has(id)) ||
        (msgId && parentMessageIds.has(msgId)) ||
        callIds.some((callId) => parentCallIds.has(callId))
      ) {
        start = i + 1;
        hasParentBoundary = true;
      }
    }
  }

  let hasTimestampEvidence = false;
  if (meta.createdAt !== undefined) {
    for (let i = 0; i < rows.length; i++) {
      const ts = rowTimestampMs(rows[i]);
      if (ts !== undefined) {
        hasTimestampEvidence = true;
        if (ts < meta.createdAt) {
          start = Math.max(start, i + 1);
        }
      }
    }
  }

  if (hasExplicitBoundary || hasParentBoundary) {
    return rows.slice(start);
  }

  if (hasTimestampEvidence && meta.createdAt !== undefined) {
    let provenStart = start;
    while (provenStart < rows.length) {
      const ts = rowTimestampMs(rows[provenStart]);
      const sid = rowSessionId(rows[provenStart]);
      if (
        (ts !== undefined && ts >= meta.createdAt) ||
        (meta.sessionId && sid === meta.sessionId)
      ) {
        break;
      }
      provenStart += 1;
    }
    return rows.slice(provenStart);
  }

  if (hasSessionIdEvidence && meta.sessionId) {
    let provenStart = start;
    while (provenStart < rows.length && rowSessionId(rows[provenStart]) !== meta.sessionId) {
      provenStart += 1;
    }
    return rows.slice(provenStart);
  }

  return [];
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

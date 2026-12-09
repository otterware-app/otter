/**
 * Search, Gmail's way: every query runs through the server's own search
 * (Gmail's engine: all operators, all mail, attachments and recipients
 * included), so results are the truth rather than whatever this device
 * happens to have cached. Results are conversations, newest first, merged
 * across the accounts in scope; only matches missing from the cache are
 * fetched. Offline, it falls back to the local index and says so, as do
 * providers without server search.
 */

import { handle } from "../ipc.ts";
import { logger } from "../logger.ts";
import { providerFor } from "../providers/index.ts";
import { resolveMailbox } from "../services/alias-mailboxes.ts";
import * as mailStore from "../services/mail-store.ts";
import type { AliasScope } from "../services/mail-store.ts";
import { runAsTask } from "./ipc-budget.ts";
import type { MessageSummary } from "../types.ts";

const PAGE_SIZE = 50;

type Cursors = Record<string, string | null>;

type SearchResult = {
  messages: MessageSummary[];
  cursors?: Cursors;
  estimate: number;
  offline?: boolean;
  /** Mailboxes whose search failed, left out of the results. */
  failed?: string[];
};

async function searchAccount(
  mailbox: string,
  q: string,
  cursor: string | undefined,
  localOnly = false,
): Promise<{ rows: MessageSummary[]; next: string | null; estimate: number }> {
  const { accountId, scope } = await resolveMailbox(mailbox);
  // Searching a parent finds all of its mail, on its server, its alias mailboxes' too.
  const alias = scope && "address" in scope ? scope : undefined;
  const provider = providerFor(accountId);
  if (localOnly || !provider.search || alias) {
    return searchLocal(accountId, q, alias, cursor);
  }
  const page = await provider.search(accountId, q, cursor, PAGE_SIZE);
  const unknown = mailStore.filterUnknownIds(
    accountId,
    page.refs.map((r) => r.id),
  );
  if (unknown.length > 0) {
    mailStore.upsertMessages(accountId, await provider.getSummaries(accountId, unknown));
  }
  const threadIds = [...new Set(page.refs.map((r) => r.threadId))];
  const rows = mailStore.getThreadSummaries(accountId, threadIds).map((m) => ({ ...m, accountId }));
  return { rows, next: page.nextPageToken ?? null, estimate: page.resultSizeEstimate };
}

const SYSTEM_LABELS: Record<string, string> = {
  inbox: "INBOX",
  sent: "SENT",
  draft: "DRAFT",
  drafts: "DRAFT",
  spam: "SPAM",
  junk: "SPAM",
  trash: "TRASH",
  starred: "STARRED",
  flagged: "STARRED",
  unread: "UNREAD",
  important: "IMPORTANT",
};
const DAY_MS = 86_400_000;
const AGE_MS: Record<string, number> = {
  d: DAY_MS,
  w: 7 * DAY_MS,
  m: 30 * DAY_MS,
  y: 365 * DAY_MS,
};
const slug = (name: string) => name.toLowerCase().replace(/[\s/]+/g, "-");

type Operator = { key: string; value: string; negated: boolean };

function operatorsOf(q: string): Operator[] {
  return [...q.matchAll(/(^|\s)(-?)([a-z_]+):("[^"]*"|\S+)/gi)].map((m) => ({
    key: m[3].toLowerCase(),
    value: m[4].replace(/^"|"$/g, "").toLowerCase(),
    negated: m[2] === "-",
  }));
}

function labelOf(accountId: string, op: Operator): string | null {
  if (op.key === "in" || op.key === "is") {
    if (SYSTEM_LABELS[op.value]) return SYSTEM_LABELS[op.value];
  }
  if (op.key !== "in" && op.key !== "label") return null;
  const label = mailStore
    .getLabels(accountId)
    .find((l) => slug(l.name) === slug(op.value) || l.id.toLowerCase() === op.value);
  return label?.id ?? null;
}

/** Whether a cached thread summary matches one operator; ones this can't judge match. */
function matches(accountId: string, m: MessageSummary, op: Operator): boolean {
  const includes = (...texts: (string | undefined)[]) =>
    texts.some((t) => t?.toLowerCase().includes(op.value));
  const labels = m.threadLabelIds?.length ? m.threadLabelIds : m.labelIds;
  switch (op.key) {
    case "in":
    case "label":
    case "is": {
      if (op.value === "anywhere") return true;
      if (op.value === "read") return !(m.threadUnread ?? m.unread);
      if (op.value === "unread") return Boolean(m.threadUnread ?? m.unread);
      if (op.value === "starred" || op.value === "flagged")
        return Boolean(m.threadStarred ?? m.starred) || labels.includes("STARRED");
      const label = labelOf(accountId, op);
      return label !== null && labels.includes(label);
    }
    case "from": {
      const target = op.value === "me" ? accountId.toLowerCase() : op.value;
      const hit = (text?: string) => text?.toLowerCase().includes(target) ?? false;
      return (
        hit(m.fromName) ||
        hit(m.fromEmail) ||
        (m.threadSenders?.some((s) => hit(s.name) || hit(s.email)) ?? false)
      );
    }
    case "to":
    case "cc": {
      const target = op.value === "me" ? accountId.toLowerCase() : op.value;
      return (
        (m.to?.toLowerCase().includes(target) ?? false) ||
        (m.cc?.toLowerCase().includes(target) ?? false)
      );
    }
    case "subject":
      return includes(m.subject);
    case "has":
      return op.value !== "attachment" || m.hasAttachments;
    case "older_than":
    case "newer_than": {
      const age = /^(\d+)([dwmy])$/.exec(op.value);
      if (!age) return true;
      const cutoff = Date.now() - Number(age[1]) * AGE_MS[age[2]];
      return op.key === "older_than" ? m.date < cutoff : m.date > cutoff;
    }
    case "after":
    case "before": {
      const time = new Date(op.value.replace(/\//g, "-")).getTime();
      if (Number.isNaN(time)) return true;
      return op.key === "after" ? m.date >= time : m.date < time;
    }
    default:
      return true;
  }
}

/**
 * Search in the local index, with Gmail's common operators (`in:`, `from:`,
 * `is:unread`, `has:attachment`, `newer_than:`…) applied to what it finds, so
 * the search bar and its chips work the same locally, offline, and on mailboxes
 * without server search.
 */
function searchLocal(
  accountId: string,
  q: string,
  alias?: AliasScope,
  cursor?: string,
): { rows: MessageSummary[]; next: string | null; estimate: number } {
  const ops = operatorsOf(q);
  const labelId = ops
    .filter((op) => !op.negated)
    .map((op) => labelOf(accountId, op))
    .find((id) => id !== null && id !== "UNREAD" && id !== "STARRED" && id !== "IMPORTANT");
  const includeSpamTrash = ops.some(
    (op) => !op.negated && op.key === "in" && op.value === "anywhere",
  );
  // `from:` and `subject:` match the free-text FTS columns; `to:`/`cc:` match recipient columns.
  const text = [
    freeText(q),
    ...ops
      .filter((op) => !op.negated && (op.key === "from" || op.key === "subject"))
      .map((op) => (op.value === "me" ? accountId : op.value)),
  ]
    .filter(Boolean)
    .join(" ");
  const recipientQuery = ops
    .filter((op) => !op.negated && (op.key === "to" || op.key === "cc"))
    .map((op) => (op.value === "me" ? accountId : op.value))
    .filter(Boolean)
    .join(" ");
  const unread = ops.some((op) => !op.negated && op.key === "is" && op.value === "unread");
  const starred = ops.some(
    (op) => !op.negated && op.key === "is" && (op.value === "starred" || op.value === "flagged"),
  );
  const important = ops.some((op) => !op.negated && op.key === "is" && op.value === "important");
  const attachments = ops.some(
    (op) => !op.negated && op.key === "has" && op.value === "attachment",
  );
  const offset = cursor ? Number.parseInt(cursor, 10) || 0 : 0;
  const page = mailStore.searchMessages(text, accountId, offset, 500, {
    labelId: labelId ?? undefined,
    mailbox: alias,
    recipientQuery: recipientQuery || undefined,
    unread: unread || undefined,
    starred: starred || undefined,
    important: important || undefined,
    hasAttachments: attachments || undefined,
    includeSpamTrash: includeSpamTrash || undefined,
  });
  const filtered = page.messages.filter((m) =>
    ops.every((op) => matches(accountId, m, op) !== op.negated),
  );
  const rows = filtered.slice(0, PAGE_SIZE);
  const hasMore = filtered.length > PAGE_SIZE || page.hasMore;
  return {
    rows,
    next: hasMore ? String(offset + PAGE_SIZE) : null,
    estimate: filtered.length,
  };
}

function isOffline(error: unknown): boolean {
  const text = String(error);
  return /fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|network/i.test(text);
}

function freeText(q: string): string {
  return q
    .replace(/(^|\s)-?[a-z_]+:("[^"]*"|\([^)]*\)|\S+)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export async function searchMail(
  q: string,
  accountIds: string[],
  cursors?: Cursors,
  localOnly = false,
): Promise<SearchResult> {
  const active = accountIds.filter((id) => !cursors || cursors[id] !== null);
  const settled = await Promise.allSettled(
    active.map((id) => searchAccount(id, q, cursors?.[id] ?? undefined, localOnly)),
  );

  const failures = settled.filter((s) => s.status === "rejected");
  if (!localOnly && failures.length === settled.length && failures.length > 0) {
    const reason = (failures[0] as PromiseRejectedResult).reason;
    if (!isOffline(reason)) throw reason;
    logger.info("search", "offline, using the local index", { q });
    const offlineResult = await searchMail(q, accountIds, cursors, true);
    return { ...offlineResult, offline: true };
  }

  const next: Cursors = { ...cursors };
  let estimate = 0;
  const rows: MessageSummary[] = [];
  const failed: string[] = [];
  settled.forEach((s, i) => {
    const accountId = active[i];
    if (s.status === "fulfilled") {
      rows.push(...s.value.rows);
      next[accountId] = s.value.next;
      estimate += s.value.estimate;
    } else {
      logger.info("search", "account search failed", { accountId, error: String(s.reason) });
      next[accountId] = null;
      failed.push(accountId);
    }
  });
  for (const id of accountIds) if (!(id in next)) next[id] = null;
  rows.sort((a, b) => b.date - a.date);
  const more = Object.values(next).some((c) => c !== null);
  return {
    messages: rows,
    cursors: more ? next : undefined,
    estimate,
    ...(failed.length > 0 ? { failed } : {}),
  };
}

export function registerSearchHandlers(): void {
  handle("gmail:search", async (params: unknown) => {
    const p = params as Record<string, unknown> | undefined;
    const q = typeof p?.q === "string" ? p.q.trim() : "";
    const accountIds = Array.isArray(p?.accountIds)
      ? p.accountIds.filter((id): id is string => typeof id === "string")
      : [];
    const cursors =
      p?.cursors && typeof p.cursors === "object" ? (p.cursors as Cursors) : undefined;
    const localOnly = p?.localOnly === true;
    const taskId = typeof p?.taskId === "string" ? p.taskId : undefined;
    if (!q || accountIds.length === 0) return { messages: [], estimate: 0 };
    logger.info("search", "gmail search", {
      accounts: accountIds.length,
      paged: Boolean(cursors),
      localOnly,
    });
    if (localOnly) return searchMail(q, accountIds, cursors, true);
    return runAsTask(taskId, () => searchMail(q, accountIds, cursors));
  });
}

import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import type { MailOperations, MailSearchResult } from "@otter/contracts/mail-operations";
import { attempt, evaluate, type Operations } from "@otter/runtime/effects";
import { logger } from "@otter/runtime/logger";
import { providerFor } from "../providers/index.ts";
import { resolveMailbox } from "../accounts/alias-mailboxes.ts";
import { type MailboxSession } from "@otter/runtime/connections/session";
import { mailEnabled, assertMailEnabled } from "../visibility.ts";
import { mailActivity } from "../activity.ts";
import * as mailStore from "../storage/mail-store.ts";
import type { AliasScope } from "../storage/mail-store.ts";
import type { MessageSummary } from "@otter/contracts/mail-model";

const PAGE_SIZE = 50;

type Cursors = Record<string, string | null>;

const searchAccount = Effect.fn("Mail.searchAccount")(function* (
  mailbox: MailboxSession,
  q: string,
  cursor: string | undefined,
  localOnly: boolean,
) {
  yield* evaluate(mailbox.assertActive);
  const { accountId, scope } = yield* attempt(() => resolveMailbox(mailbox.accountId));
  yield* evaluate(mailbox.assertActive);
  const owner = yield* evaluate(() => mailActivity(assertMailEnabled(accountId)));
  const alias = scope && "address" in scope ? scope : undefined;
  const provider = yield* evaluate(() => providerFor(accountId));
  if (localOnly || !provider.search || alias)
    return { owner, ...(yield* searchLocal(owner, q, alias, cursor)) };

  const page = yield* attempt(() => provider.search!(accountId, q, cursor, PAGE_SIZE));
  yield* evaluate(owner.assertActive);
  const unknown = mailStore.filterUnknownIds(
    accountId,
    page.refs.map((r) => r.id),
  );
  if (unknown.length > 0) {
    const fresh = yield* attempt(() => provider.getSummaries(accountId, unknown));
    yield* evaluate(owner.assertActive);
    const missing = new Set(mailStore.filterUnknownIds(accountId, unknown));
    mailStore.upsertMessages(
      accountId,
      fresh.filter((row) => missing.has(row.id)),
    );
  }
  const threadIds = [...new Set(page.refs.map((r) => r.threadId))];
  const rows = mailStore.getThreadSummaries(accountId, threadIds).map((m) => ({ ...m, accountId }));
  return { owner, rows, next: page.nextPageToken ?? null, estimate: page.resultSizeEstimate };
});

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
const searchLocal = Effect.fn("Mail.searchLocal")(function* (
  owner: MailboxSession,
  q: string,
  alias?: AliasScope,
  cursor?: string,
) {
  const { accountId } = owner;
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
  const start = Number(cursor);
  let offset = Number.isSafeInteger(start) && start >= 0 ? start : 0;
  const scope = {
    postFilter: ops.length > 0,
    labelId: labelId ?? undefined,
    mailbox: alias,
    recipientQuery: recipientQuery || undefined,
    unread: unread || undefined,
    starred: starred || undefined,
    important: important || undefined,
    hasAttachments: attachments || undefined,
    includeSpamTrash: includeSpamTrash || undefined,
  };
  const rows: MessageSummary[] = [];
  // The cursor counts candidates consumed, including skipped rows. Look one match ahead
  // so a sparse filter never creates an empty final page.
  while (true) {
    const page = yield* evaluate(() => {
      owner.assertActive();
      return mailStore.searchMessages(text, accountId, offset, 500, scope);
    });
    for (const message of page.messages) {
      if (ops.every((op) => matches(accountId, message, op) !== op.negated)) {
        if (rows.length === PAGE_SIZE)
          return { rows, next: String(offset), estimate: rows.length + 1 };
        rows.push(message);
      }
      offset++;
    }
    if (!page.hasMore || page.messages.length === 0)
      return { rows, next: null, estimate: rows.length };
    yield* Effect.sleep(0);
  }
});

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

export const searchMail = Effect.fn("Mail.search")(function* (
  q: string,
  accountIds: string[],
  cursors?: Cursors,
  localOnly = false,
) {
  const active = [...new Set(accountIds)]
    .filter((id) => mailEnabled(id) && (!cursors || cursors[id] !== null))
    .map(mailActivity);
  const search = (local: boolean) =>
    Effect.forEach(
      active,
      (mailbox) =>
        Effect.result(searchAccount(mailbox, q, cursors?.[mailbox.accountId] ?? undefined, local)),
      { concurrency: 4 },
    );
  let settled = yield* search(localOnly);
  const failures = settled.filter(Result.isFailure);
  const offline = !localOnly && failures.length === settled.length && failures.length > 0;
  if (offline) {
    const refused = failures.find(({ failure }) => !isOffline(failure));
    if (refused) return yield* Effect.fail(refused.failure);
    yield* evaluate(() => active.forEach((mailbox) => mailbox.assertActive()));
    logger.info("search", "offline, using the local index");
    settled = yield* search(true);
  }

  const next: Cursors = {};
  let estimate = 0;
  const messages: MessageSummary[] = [];
  const failed: string[] = [];
  settled.forEach((s, i) => {
    const { accountId } = active[i];
    if (Result.isSuccess(s) && s.success.owner.current()) {
      messages.push(...s.success.rows);
      next[accountId] = s.success.next;
      estimate += s.success.estimate;
    } else {
      next[accountId] = null;
      failed.push(accountId);
    }
  });
  for (const id of accountIds) if (!(id in next)) next[id] = null;
  messages.sort((a, b) => b.date - a.date);
  return {
    messages,
    cursors: Object.values(next).some((c) => c !== null) ? next : undefined,
    estimate,
    ...(offline ? { offline: true } : {}),
    ...(failed.length ? { failed } : {}),
  } satisfies MailSearchResult;
});

export const searchOperations: Pick<Operations<MailOperations>, "search"> = {
  search(params) {
    const q = typeof params?.q === "string" ? params.q.trim() : "";
    const ids = Array.isArray(params?.accountIds)
      ? params.accountIds.filter((id) => typeof id === "string")
      : [];
    if (!q || !ids.length) return Effect.succeed({ messages: [], estimate: 0 });
    return searchMail(q, ids, params.cursors, params.localOnly === true);
  },
};

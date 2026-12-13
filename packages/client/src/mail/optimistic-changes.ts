import { type InfiniteData, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { inThreadChange, landLabelChange } from "@otter/contracts";
import {
  type ModifyMessageParams,
  type ModifyThreadParams,
  type ListMessagesResult,
} from "./api.ts";
import { ALL_MAIL_LABEL_ID } from "./label-names.ts";
import {
  type MailAccount,
  type MailLabel,
  type MessageDetail,
  type MessageSummary,
  type CombinedRule,
} from "./types.ts";
import { queryKeys } from "./query-keys.ts";

type LabelCountDelta = { total: number; unread: number };

function computeLabelCountDeltas(
  priorLabelIds: string[],
  addLabelIds: string[],
  removeLabelIds: string[],
): Map<string, LabelCountDelta> {
  const priorUnread = priorLabelIds.includes("UNREAD");
  const labelSet = new Set(priorLabelIds);
  for (const lid of removeLabelIds) labelSet.delete(lid);
  for (const lid of addLabelIds) labelSet.add(lid);
  const newLabelIds = [...labelSet];
  const newUnread = newLabelIds.includes("UNREAD");

  const deltas = new Map<string, LabelCountDelta>();
  const bump = (labelId: string, total: number, unread: number) => {
    const cur = deltas.get(labelId) ?? { total: 0, unread: 0 };
    deltas.set(labelId, { total: cur.total + total, unread: cur.unread + unread });
  };

  for (const lid of addLabelIds) {
    if (!priorLabelIds.includes(lid)) bump(lid, 1, newUnread ? 1 : 0);
  }
  for (const lid of removeLabelIds) {
    if (priorLabelIds.includes(lid)) bump(lid, -1, priorUnread ? -1 : 0);
  }
  // Toggling UNREAD itself changes the unread count of every *other* label the
  // message already carries (Gmail's per-label unread counters aggregate across
  // all labels on a message), so sweep those separately from the add/remove diff.
  if (priorUnread !== newUnread) {
    const sign = newUnread ? 1 : -1;
    for (const lid of newLabelIds) {
      if (lid === "UNREAD" || addLabelIds.includes(lid) || removeLabelIds.includes(lid)) continue;
      bump(lid, 0, sign);
    }
  }
  return deltas;
}

function applyLabelCountDeltas(
  labels: MailLabel[] | undefined,
  deltas: Map<string, LabelCountDelta>,
): MailLabel[] | undefined {
  if (!labels || deltas.size === 0) return labels;
  return labels.map((l) => {
    const delta = deltas.get(l.id);
    if (!delta) return l;
    return {
      ...l,
      total: Math.max(0, (l.total ?? 0) + delta.total),
      unread: Math.max(0, (l.unread ?? 0) + delta.unread),
    };
  });
}

export function removeMessagesFromInfiniteData(
  data: InfiniteData<ListMessagesResult> | undefined,
  match: (m: MessageSummary) => boolean,
): InfiniteData<ListMessagesResult> | undefined {
  if (!data) return data;
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      messages: page.messages.filter((m) => !match(m)),
    })),
  };
}

/**
 * Optimistically applies a label change to a row. `scope` says what changed:
 * a whole thread (its label union changes the same way) or one message (an
 * added label joins the thread's union; a removed one may still be on sibling
 * messages, so the union keeps it until the server refresh).
 */
function applyLabelPatch<T extends MessageSummary>(
  m: T,
  addLabelIds: string[],
  removeLabelIds: string[],
  scope: "thread" | "message" = "message",
  archiveFolder?: boolean,
): T {
  const patch = (ids: string[], removals: string[], thread = false) => {
    const landed = landLabelChange(ids, addLabelIds, removals, { archiveFolder, thread });
    const set = new Set(ids);
    for (const lid of landed.remove) set.delete(lid);
    for (const lid of landed.add) set.add(lid);
    return [...set];
  };
  const labelIds = patch(m.labelIds, removeLabelIds, scope === "thread");
  const unread = labelIds.includes("UNREAD");
  const starred = labelIds.includes("STARRED");
  return {
    ...m,
    labelIds,
    unread,
    starred,
    threadUnread: m.threadUnread === undefined ? undefined : unread,
    threadStarred: m.threadStarred === undefined ? undefined : starred,
    threadLabelIds:
      m.threadLabelIds === undefined
        ? undefined
        : scope === "thread"
          ? patch(m.threadLabelIds, removeLabelIds)
          : [...new Set([...m.threadLabelIds, ...labelIds])],
  };
}

export function archiveFolderOf(qc: QueryClient, accountId: string): boolean | undefined {
  return qc.getQueryData<MailAccount[]>(queryKeys.accounts())?.find((a) => a.id === accountId)
    ?.capabilities?.archiveFolder;
}

export type ChangeTarget =
  | ModifyMessageParams
  | ModifyThreadParams
  | { accountId: string; threadIds: string[] };
type Change = ChangeTarget & {
  action: "labels" | "trash" | "restore" | "delete";
};

const lists = (accountId: string) => [
  ["gmail:messages", accountId],
  ["gmail:combinedMessages"],
  ["gmail:searchMessages"],
  ["gmail-search"],
];

function leavesList(key: QueryKey, accountId: string, removed: string[], leavesAllMail: boolean) {
  if (key[0] === "gmail:messages") {
    const label = key[2];
    return (
      typeof label === "string" &&
      (removed.includes(label) || (leavesAllMail && label === ALL_MAIL_LABEL_ID))
    );
  }
  if (key[0] !== "gmail:combinedMessages") return false;
  const rules = (key[1] as CombinedRule[]).filter((rule) => rule.accountId === accountId);
  return (
    rules.length > 0 &&
    rules.every(
      (rule) =>
        rule.allOf.some((id) => removed.includes(id)) || (leavesAllMail && !rule.allOf.length),
    )
  );
}

function cachedChanges(qc: QueryClient) {
  const revert: Array<() => void> = [];
  function replace<T>(key: QueryKey, before: T, next: T) {
    if (next === before) return;
    // Cancel only a refresh we're about to overwrite. Marking a thread read often
    // races the first body fetch, which has no cached value to restore.
    if (qc.getQueryState(key)?.fetchStatus !== "idle")
      void qc.cancelQueries({ queryKey: key, exact: true });
    const applied = qc.setQueryData<T>(key, next);
    if (applied === before) return;
    revert.push(() => {
      // Never restore a whole page over a newer edit, a sync or another account's update.
      if (qc.getQueryData(key) === applied) qc.setQueryData<T>(key, before);
      else void qc.invalidateQueries({ queryKey: key, exact: true });
    });
  }
  return {
    replace,
    rollback: () => {
      for (const restore of revert) restore();
    },
  };
}

/** Apply a mailbox change across every cached representation of the affected rows. */
export function previewChange(qc: QueryClient, change: Change) {
  const { accountId, action } = change;
  const messageId = "messageId" in change ? change.messageId : undefined;
  const from = "from" in change ? change.from : undefined;
  const ids = new Set(
    "threadIds" in change ? change.threadIds : "threadId" in change ? [change.threadId] : [],
  );
  const archiveFolder = archiveFolderOf(qc, accountId);
  const add =
    action === "trash"
      ? ["TRASH"]
      : (("addLabelIds" in change ? change.addLabelIds : undefined) ?? []);
  const remove =
    action === "trash"
      ? ["INBOX"]
      : action === "restore"
        ? ["TRASH"]
        : (("removeLabelIds" in change ? change.removeLabelIds : undefined) ?? []);
  const labels = queryKeys.labels(accountId);
  const threads = ["gmail:thread", accountId];
  const details = messageId
    ? queryKeys.message(accountId, messageId)
    : ["gmail:message", accountId];
  const prefixes = lists(accountId);
  const { replace, rollback } = cachedChanges(qc);
  const applies = (m: MessageSummary) =>
    !!messageId || !archiveFolder || inThreadChange(m.labelIds, add, remove, from);
  const matches = (m: MessageSummary, owner?: unknown) =>
    (m.accountId ?? owner) === accountId &&
    (messageId ? m.id === messageId : ids.has(m.threadId || m.id));
  const patch = <T extends MessageSummary>(m: T) =>
    applyLabelPatch(m, add, remove, messageId ? "message" : "thread", archiveFolder);

  const changed = new Map<string, MessageSummary>();
  const preview = (m: MessageSummary) => {
    if (!matches(m, accountId) || !applies(m)) return m;
    changed.set(m.id, m);
    return patch(m);
  };
  for (const [key, rows] of qc.getQueriesData<MessageSummary[]>({ queryKey: threads })) {
    if (!rows || !rows.some((row) => matches(row, accountId))) continue;
    if (action === "delete") {
      const kept = rows.filter((m) => !matches(m, accountId));
      for (const row of rows) if (matches(row, accountId)) changed.set(row.id, row);
      replace(key, rows, kept);
    } else replace(key, rows, rows.map(preview));
  }
  for (const [key, row] of qc.getQueriesData<MessageDetail | null>({ queryKey: details })) {
    if (!row || !matches(row, accountId)) continue;
    if (action === "delete") {
      changed.set(row.id, row);
      replace(key, row, null);
    } else replace(key, row, preview(row));
  }

  const leavesAllMail = add.includes("SPAM") || add.includes("TRASH");
  const leaves = landLabelChange([], add, remove, { archiveFolder }).remove;
  for (const queryKey of prefixes) {
    for (const [key, old] of qc.getQueriesData<InfiniteData<ListMessagesResult>>({ queryKey })) {
      if (!old) continue;
      const owner =
        key[0] === "gmail:messages" || key[0] === "gmail:searchMessages" ? key[1] : undefined;
      const drop =
        action === "delete" ||
        (action === "trash" && key[0] !== "gmail-search") ||
        (!messageId && leavesList(key, accountId, leaves, leavesAllMail));
      let touched = false;
      const pages = old.pages.map((page) => {
        if (!page.messages.some((m) => matches(m, owner))) return page;
        touched = true;
        const messages = page.messages.flatMap((m) => {
          if (!matches(m, owner)) return [m];
          if (messageId && !changed.has(m.id)) changed.set(m.id, m);
          if (drop) return [];
          return [applies(m) ? patch(m) : m];
        });
        return { ...page, messages };
      });
      if (touched) replace(key, old, { ...old, pages });
    }
  }

  const counts = qc.getQueryData<MailLabel[]>(labels);
  if (counts) {
    const merged = new Map<string, LabelCountDelta>();
    for (const m of changed.values()) {
      const landed =
        action === "delete" || action === "trash"
          ? { add: [], remove: m.labelIds }
          : landLabelChange(m.labelIds, add, remove, {
              archiveFolder,
              thread: !messageId && !from,
            });
      for (const [id, delta] of computeLabelCountDeltas(m.labelIds, landed.add, landed.remove)) {
        const prior = merged.get(id) ?? { total: 0, unread: 0 };
        merged.set(id, { total: prior.total + delta.total, unread: prior.unread + delta.unread });
      }
    }
    replace(labels, counts, applyLabelCountDeltas(counts, merged));
  }
  return rollback;
}

export function refreshAfterChange(qc: QueryClient, accountId: string, flagsOnly = false) {
  void qc.invalidateQueries({ queryKey: queryKeys.labels(accountId) });
  void qc.invalidateQueries({ queryKey: ["gmail:combinedCounts"] });
  // A read or star toggle already reached every page. Refetching them all is expensive.
  if (flagsOnly) return;
  for (const queryKey of [
    ...lists(accountId),
    ["gmail:message", accountId],
    ["gmail:thread", accountId],
  ])
    void qc.invalidateQueries({ queryKey });
}

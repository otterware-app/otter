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
  type MessageSummary,
  type CombinedRule,
} from "./types.ts";
import { queryKeys } from "./query-keys.ts";

type LabelCountDelta = { total: number; unread: number };

function addLabelCountDeltas(
  deltas: Map<string, LabelCountDelta>,
  priorLabelIds: string[],
  addLabelIds: string[],
  removeLabelIds: string[],
) {
  const priorUnread = priorLabelIds.includes("UNREAD");
  const labelSet = new Set(priorLabelIds);
  for (const lid of removeLabelIds) labelSet.delete(lid);
  for (const lid of addLabelIds) labelSet.add(lid);
  const newLabelIds = [...labelSet];
  const newUnread = newLabelIds.includes("UNREAD");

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

type RowChange = ReturnType<typeof rowChange>;
type ChangedRows = Map<string, MessageSummary>;
type ReplaceCached = ReturnType<typeof cachedChanges>["replace"];

function labelEdit(change: Change): { add: string[]; remove: string[] } {
  if (change.action === "trash") return { add: ["TRASH"], remove: ["INBOX"] };
  const { addLabelIds = [], removeLabelIds = [] } = "threadIds" in change ? {} : change;
  return { add: addLabelIds, remove: change.action === "restore" ? ["TRASH"] : removeLabelIds };
}

const rowChange = (qc: QueryClient, change: Change) => ({
  accountId: change.accountId,
  action: change.action,
  messageId: "messageId" in change ? change.messageId : undefined,
  threadIds: new Set(
    "threadIds" in change ? change.threadIds : "threadId" in change ? [change.threadId] : [],
  ),
  from: "from" in change ? change.from : undefined,
  ...labelEdit(change),
  archiveFolder: archiveFolderOf(qc, change.accountId),
});

function targets(change: RowChange, m: MessageSummary, listOwner?: unknown): boolean {
  if ((m.accountId ?? listOwner) !== change.accountId) return false;
  return change.messageId ? m.id === change.messageId : change.threadIds.has(m.threadId || m.id);
}

function changesLabels(change: RowChange, m: MessageSummary): boolean {
  const { messageId, archiveFolder, add, remove, from } = change;
  return !!messageId || !archiveFolder || inThreadChange(m.labelIds, add, remove, from);
}

const patched = <T extends MessageSummary>(change: RowChange, m: T): T =>
  changesLabels(change, m)
    ? applyLabelPatch(
        m,
        change.add,
        change.remove,
        change.messageId ? "message" : "thread",
        change.archiveFolder,
      )
    : m;

function previewOpenMail(qc: QueryClient, change: RowChange, replace: ReplaceCached): ChangedRows {
  const { accountId, messageId, action } = change;
  const changed: ChangedRows = new Map();
  const preview = (m: MessageSummary): MessageSummary | null => {
    if (!targets(change, m, accountId)) return m;
    const deleted = action === "delete";
    if (deleted || changesLabels(change, m)) changed.set(m.id, m);
    return deleted ? null : patched(change, m);
  };
  const threads = ["gmail:thread", accountId];
  for (const [key, rows] of qc.getQueriesData<MessageSummary[]>({ queryKey: threads })) {
    if (!rows?.some((row) => targets(change, row, accountId))) continue;
    replace(
      key,
      rows,
      rows.map(preview).filter((row) => row !== null),
    );
  }
  const details = messageId
    ? queryKeys.message(accountId, messageId)
    : ["gmail:message", accountId];
  for (const [key, row] of qc.getQueriesData<MessageSummary | null>({ queryKey: details })) {
    if (row && targets(change, row, accountId)) replace(key, row, preview(row));
  }
  return changed;
}

function dropsFromList(key: QueryKey, change: RowChange): boolean {
  const { accountId, action, messageId, add, remove, archiveFolder } = change;
  if (action === "delete") return true;
  if (action === "trash" && key[0] !== "gmail-search") return true;
  if (messageId) return false;
  const leavesAllMail = add.includes("SPAM") || add.includes("TRASH");
  const removed = landLabelChange([], add, remove, { archiveFolder }).remove;
  return leavesList(key, accountId, removed, leavesAllMail);
}

function previewLists(
  qc: QueryClient,
  change: RowChange,
  replace: ReplaceCached,
  changed: ChangedRows,
) {
  const previewPage = (key: QueryKey, page: ListMessagesResult): ListMessagesResult => {
    const listsOneMailbox = key[0] === "gmail:messages" || key[0] === "gmail:searchMessages";
    const targeted = (m: MessageSummary) =>
      targets(change, m, listsOneMailbox ? key[1] : undefined);
    if (!page.messages.some(targeted)) return page;
    const dropped = dropsFromList(key, change);
    const messages = page.messages.flatMap((m) => {
      if (!targeted(m)) return [m];
      if (change.messageId && !changed.has(m.id)) changed.set(m.id, m);
      return dropped ? [] : [patched(change, m)];
    });
    return { ...page, messages };
  };
  const cached = lists(change.accountId).flatMap((queryKey) =>
    qc.getQueriesData<InfiniteData<ListMessagesResult>>({ queryKey }),
  );
  for (const [key, list] of cached) {
    if (!list) continue;
    const pages = list.pages.map((page) => previewPage(key, page));
    if (pages.some((page, i) => page !== list.pages[i])) replace(key, list, { ...list, pages });
  }
}

function countDeltas(change: RowChange, changed: ChangedRows): Map<string, LabelCountDelta> {
  const { action, add, remove, archiveFolder, messageId, from } = change;
  const leavesMailbox = action === "delete" || action === "trash";
  const thread = !messageId && !from;
  const deltas = new Map<string, LabelCountDelta>();
  for (const { labelIds } of changed.values()) {
    const landed = leavesMailbox
      ? { add: [], remove: labelIds }
      : landLabelChange(labelIds, add, remove, { archiveFolder, thread });
    addLabelCountDeltas(deltas, labelIds, landed.add, landed.remove);
  }
  return deltas;
}

export function previewChange(qc: QueryClient, requested: Change) {
  const change = rowChange(qc, requested);
  const { replace, rollback } = cachedChanges(qc);
  const changed = previewOpenMail(qc, change, replace);
  previewLists(qc, change, replace, changed);

  const labels = queryKeys.labels(change.accountId);
  const counts = qc.getQueryData<MailLabel[]>(labels);
  if (counts) replace(labels, counts, applyLabelCountDeltas(counts, countDeltas(change, changed)));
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

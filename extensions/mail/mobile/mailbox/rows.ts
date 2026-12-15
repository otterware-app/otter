import { uniqueListRows } from "../../client/list-keys.ts";
import type { ListMessagesResult } from "../../client/api.ts";
import { groupMessagesByDay } from "../../client/rows.ts";
import type { MessageSummary } from "../../client/types.ts";

import type { RecoveryDraft } from "../draft-recovery.ts";

export type Row =
  | { day: number; count: number; unread: number; collapsed: boolean }
  | { message: MessageSummary };
export const unread = (message: MessageSummary) => message.threadUnread ?? message.unread;

// A message keeps its row while the list refetches (React Query keeps unchanged messages as they
// were), so the rows that didn't change aren't drawn again.
const messageRows = new WeakMap<MessageSummary, Row>();
function messageRow(message: MessageSummary): Row {
  let row = messageRows.get(message);
  if (!row) messageRows.set(message, (row = { message }));
  return row;
}

export function mailboxMessages(
  pages: Pick<ListMessagesResult, "messages">[] | undefined,
  drafts?: Pick<RecoveryDraft, "anchor">[],
) {
  const messages = uniqueListRows(pages?.flatMap((page) => page.messages) ?? []);
  if (!drafts?.length) return messages;
  const known = new Set(drafts.map(({ anchor }) => anchor.messageId));
  return messages.filter(({ id }) => !known.has(id));
}

export function listRows(listed: MessageSummary[], collapsed: Set<number> | null): Row[] {
  if (!collapsed) return listed.map(messageRow);
  return groupMessagesByDay(listed).flatMap(({ day, messages }) => {
    const folded = collapsed.has(day);
    return [
      { day, count: messages.length, unread: messages.filter(unread).length, collapsed: folded },
      ...(folded ? [] : messages.map(messageRow)),
    ];
  });
}

export function toggle<T>(previous: Set<T> | null, id: T) {
  const next = new Set(previous);
  if (!next.delete(id)) next.add(id);
  return next;
}

export function clearSubmittedSelection(submitted: Set<string>) {
  return (current: Set<string> | null) => (current === submitted ? null : current);
}

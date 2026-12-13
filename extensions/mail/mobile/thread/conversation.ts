import type { MessageSummary } from "../../client/types.ts";
import type { NotificationThreadError } from "@otter/otter-mail-mobile/extension-kit/notifications/notification-tap";

export type ThreadTarget = {
  account: string;
  label: string;
  thread: string;
  message?: string;
  full?: string;
  source?: string;
  tap?: string;
  error?: NotificationThreadError;
  errorMessage?: string;
};

export function threadRequest(
  target: ThreadTarget,
  accountId: string | undefined,
  mailboxChanged: boolean,
) {
  if (!accountId || !target.thread || target.error || mailboxChanged) return null;
  return {
    accountId,
    threadId: target.thread,
    options:
      target.source === "notification"
        ? { hydrate: true, fullThread: target.full === "1", messageId: target.message }
        : undefined,
  };
}

export function conversation(messages: MessageSummary[], threadId: string) {
  const latest = messages.at(-1);
  if (!latest) return null;
  const summary = {
    ...latest,
    threadId: latest.threadId || threadId,
    threadLabelIds: [...new Set(messages.flatMap((message) => message.labelIds))],
    threadUnread: messages.some((message) => message.unread),
    threadStarred: messages.some((message) => message.starred),
  };
  return {
    messages,
    summary,
    replyTo: messages.findLast((message) => !message.labelIds.includes("DRAFT")),
  };
}

export type Conversation = NonNullable<ReturnType<typeof conversation>>;

// The initially cached part of a notification can precede its target. Read it only once,
// then allow the target to be marked when hydration catches up.
export function readKey(target: ThreadTarget, messages: MessageSummary[], waiting: boolean) {
  if (!messages.length || target.error || !target.thread) return;
  if (target.source !== "notification") return target.thread;
  const missing = target.message && !messages.some((entry) => entry.id === target.message);
  if (missing && waiting) return;
  return JSON.stringify([target.thread, target.tap, missing ? null : target.message]);
}

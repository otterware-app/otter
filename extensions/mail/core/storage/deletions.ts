import { backendCache } from "@otter/runtime/cache";
import { platform } from "@otter/runtime/platform";
import { mailboxSession, type MailboxSession } from "@otter/runtime/connections/session";

const MAX_TRACKED_DELETIONS = 1_000;

const recentlyDeleted = backendCache(
  () => new Map<string, { owner: MailboxSession; ids: Set<string> }>(),
);

function deleted(accountId: string) {
  const record = recentlyDeleted().get(accountId);
  return record?.owner.current() ? record.ids : undefined;
}

export function recordDeleted(accountId: string, ids: readonly string[]): void {
  if (ids.length === 0) return;
  let set = deleted(accountId);
  if (!set) {
    set = new Set();
    recentlyDeleted().set(accountId, { owner: mailboxSession(accountId), ids: set });
  }
  const added: string[] = [];
  for (const id of ids) {
    if (!set.has(id)) added.push(id);
    set.delete(id);
    set.add(id);
  }
  while (set.size > MAX_TRACKED_DELETIONS) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
  if (added.length > 0) {
    platform().broadcast?.("gmail:messages-deleted", { accountId, messageIds: added });
  }
}

export function unmarkDeleted(accountId: string, ids: readonly string[]): void {
  const set = deleted(accountId);
  if (!set) return;
  for (const id of ids) set.delete(id);
  if (set.size === 0) recentlyDeleted().delete(accountId);
}

export function wasMessageDeleted(accountId: string, messageId: string): boolean {
  return deleted(accountId)?.has(messageId) ?? false;
}

export function forgetDeletions(accountId?: string) {
  if (accountId === undefined) recentlyDeleted().clear();
  else recentlyDeleted().delete(accountId);
}

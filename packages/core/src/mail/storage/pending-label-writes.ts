// Overlay pending local labels on server reads until writes settle; even successful writes can have older reads in flight.

import { landLabelChange, type Landing } from "@otter/contracts";

import type { MessageSummary } from "@otter/contracts/mail-model";

const SETTLED_GRACE_MS = 30_000;

type PendingChange = {
  add: string[];
  remove: string[];
  landing: Landing;
  until: number;
};

const pending = new Map<string, PendingChange[]>();
const prefixOf = (accountId: string) => JSON.stringify(accountId) + ":";
const keyOf = (accountId: string, messageId: string) => prefixOf(accountId) + messageId;

export function forgetPendingLabels(accountId?: string) {
  if (accountId === undefined) return pending.clear();
  const prefix = prefixOf(accountId);
  for (const key of pending.keys()) if (key.startsWith(prefix)) pending.delete(key);
}

function live(key: string, now = Date.now()): PendingChange[] {
  const changes = pending.get(key)?.filter((c) => c.until > now) ?? [];
  if (changes.length === 0) pending.delete(key);
  else pending.set(key, changes);
  return changes;
}

export function trackLabelWrite(
  accountId: string,
  messageIds: string[],
  add: string[],
  remove: string[],
  landing: Landing = {},
): { settled: () => void; dropped: () => void } {
  const change: PendingChange = { add, remove, landing, until: Number.POSITIVE_INFINITY };
  const keys = messageIds.map((id) => keyOf(accountId, id));
  for (const key of keys) pending.set(key, [...live(key), change]);
  return {
    settled: () => {
      change.until = Date.now() + SETTLED_GRACE_MS;
    },
    dropped: () => {
      for (const key of keys) {
        const rest = (pending.get(key) ?? []).filter((c) => c !== change);
        if (rest.length === 0) pending.delete(key);
        else pending.set(key, rest);
      }
    },
  };
}

/**
 * A label's id changed (Outlook's categories are named by their id): pending
 * changes carry the new one, so they don't bring the old one back.
 */
export function renamePendingLabel(accountId: string, from: string, to: string): void {
  const prefix = prefixOf(accountId);
  const swap = (ids: string[]) => ids.map((id) => (id === from ? to : id));
  for (const [key, changes] of pending) {
    if (!key.startsWith(prefix)) continue;
    for (const change of changes) {
      change.add = swap(change.add);
      change.remove = swap(change.remove);
    }
  }
}

export function hasPendingLabelWrites(accountId: string): boolean {
  const prefix = prefixOf(accountId);
  for (const key of pending.keys()) {
    if (key.startsWith(prefix) && live(key).length > 0) return true;
  }
  return false;
}

export function withPendingLabelIds(
  accountId: string,
  messageId: string,
  labelIds: string[],
  now = Date.now(),
): string[] {
  if (pending.size === 0) return labelIds;
  const changes = live(keyOf(accountId, messageId), now);
  if (changes.length === 0) return labelIds;
  const labels = new Set(labelIds);
  for (const c of changes) {
    const landed = landLabelChange([...labels], c.add, c.remove, c.landing);
    for (const l of landed.remove) labels.delete(l);
    for (const l of landed.add) labels.add(l);
  }
  return [...labels];
}

export function withPendingLabels<T extends MessageSummary>(accountId: string, messages: T[]): T[] {
  if (pending.size === 0) return messages;
  const now = Date.now();
  return messages.map((m) => {
    const labelIds = withPendingLabelIds(accountId, m.id, m.labelIds, now);
    if (labelIds === m.labelIds) return m;
    return {
      ...m,
      labelIds,
      unread: labelIds.includes("UNREAD"),
      starred: labelIds.includes("STARRED"),
    };
  });
}

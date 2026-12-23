// Overlay pending local labels on server reads until writes settle; even successful writes can have older reads in flight.

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { landLabelChange, type Landing } from "@otter/contracts";

import type { MessageSummary } from "@otter/contracts/mail-model";
import { backendState } from "@otter/runtime/scope";
import { mailboxSession, type MailboxSession } from "@otter/runtime/connections/session";

const SETTLED_GRACE_MS = 30_000;

type PendingChange = {
  add: string[];
  remove: string[];
  landing: Landing;
  current(): boolean;
};

type Writes = Map<string, PendingChange[]>;
const mailboxes = backendState(() => new Map<string, { owner: MailboxSession; writes: Writes }>());

function writesFor(accountId: string) {
  const mailbox = mailboxes.current().get(accountId);
  return mailbox?.owner.current() ? mailbox.writes : undefined;
}

export function forgetPendingLabels(accountId?: string) {
  if (accountId === undefined) mailboxes.current().clear();
  else mailboxes.current().delete(accountId);
}

function live(pending: Writes, key: string): PendingChange[] {
  const changes = pending.get(key)?.filter((c) => c.current()) ?? [];
  if (changes.length === 0) pending.delete(key);
  else pending.set(key, changes);
  return changes;
}

export const trackLabelWrite = Effect.fnUntraced(function* (
  accountId: string,
  messageIds: string[],
  add: string[],
  remove: string[],
  landing: Landing = {},
) {
  const clock = yield* Clock.Clock;
  let until = Number.POSITIVE_INFINITY;
  const change: PendingChange = {
    add,
    remove,
    landing,
    current: () => clock.currentTimeMillisUnsafe() < until,
  };
  const ids = new Set(messageIds);
  let pending = writesFor(accountId);
  if (!pending) {
    pending = new Map<string, PendingChange[]>();
    (yield* mailboxes).set(accountId, { owner: mailboxSession(accountId), writes: pending });
  }
  for (const id of ids) pending.set(id, [...live(pending, id), change]);
  return {
    settled: () => {
      until = clock.currentTimeMillisUnsafe() + SETTLED_GRACE_MS;
    },
    dropped: () => {
      for (const key of ids) {
        const rest = (pending.get(key) ?? []).filter((c) => c !== change);
        if (rest.length === 0) pending.delete(key);
        else pending.set(key, rest);
      }
    },
  };
});

/**
 * A label's id changed (Outlook's categories are named by their id): pending
 * changes carry the new one, so they don't bring the old one back.
 */
export function renamePendingLabel(accountId: string, from: string, to: string): void {
  const pending = writesFor(accountId);
  if (!pending) return;
  const swap = (ids: string[]) => ids.map((id) => (id === from ? to : id));
  for (const changes of pending.values()) {
    for (const change of changes) {
      change.add = swap(change.add);
      change.remove = swap(change.remove);
    }
  }
}

export function hasPendingLabelWrites(accountId: string): boolean {
  const pending = writesFor(accountId);
  if (!pending) return false;
  for (const key of pending.keys()) {
    if (live(pending, key).length > 0) return true;
  }
  return false;
}

export function withPendingLabelIds(
  accountId: string,
  messageId: string,
  labelIds: string[],
): string[] {
  const pending = writesFor(accountId);
  return pending?.size ? applyChanges(pending, messageId, labelIds) : labelIds;
}

function applyChanges(pending: Writes, messageId: string, labelIds: string[]) {
  const changes = live(pending, messageId);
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
  const pending = writesFor(accountId);
  if (!pending?.size) return messages;
  return messages.map((m) => {
    const labelIds = applyChanges(pending, m.id, m.labelIds);
    if (labelIds === m.labelIds) return m;
    return {
      ...m,
      labelIds,
      unread: labelIds.includes("UNREAD"),
      starred: labelIds.includes("STARRED"),
    };
  });
}

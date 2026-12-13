import type { MessageSummary } from "@otter/contracts/mail-model";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";

import { supervised } from "../../runtime/background.ts";
import { attempt } from "../../runtime/effects.ts";
import { broadcast } from "../../runtime/events.ts";
import { jobsByKey } from "../../runtime/jobs.ts";
import { findProvider, isSignedIn } from "../providers/index.ts";
import * as store from "../storage/mail-store.ts";
import { hasPendingLabelWrites } from "../storage/pending-label-writes.ts";

const LIVE_BUDGET_MS = 2500;
const LIVE_PAGE_SIZE = 50;
const RECONCILE_COOLDOWN_MS = 60_000;

type Source = { accountId: string; labelId: string | null };
type Cursor = { pageToken?: string; exhausted: boolean };

function mailbox() {
  return {
    cursors: new Map<string | null, Cursor>(),
    fills: jobsByKey<string | null, void, Error>(),
    unread: jobsByKey<string, void, Error>(),
    checked: new Map<string, number>(),
  };
}

type Paging = ReturnType<typeof mailbox>;
const mailboxes = new Map<string, Paging>();

function paging(accountId: string) {
  let state = mailboxes.get(accountId);
  if (!state) {
    state = mailbox();
    mailboxes.set(accountId, state);
  }
  return state;
}

export function forgetLiveCursors(accountId: string) {
  const state = mailboxes.get(accountId);
  if (!state) return;
  mailboxes.delete(accountId);
  state.fills.cancelAll();
  state.unread.cancelAll();
}

export function stopPaging() {
  for (const id of mailboxes.keys()) forgetLiveCursors(id);
}

function needsLive({ accountId, labelId }: Source) {
  if (!isSignedIn(accountId) || !findProvider(accountId)?.listIds) return false;
  return (
    !store.getSyncState(accountId).fullSyncDone &&
    !paging(accountId).cursors.get(labelId)?.exhausted
  );
}

const fillPage = Effect.fn("Mail.fillPage")(function* (
  { accountId, labelId }: Source,
  state: Paging,
) {
  const provider = findProvider(accountId);
  const cursor = state.cursors.get(labelId);
  if (cursor?.exhausted || !provider?.listIds) return;
  const page = yield* attempt(() =>
    provider.listIds!(accountId, {
      labelIds: labelId ? [labelId] : [],
      pageToken: cursor?.pageToken,
      maxResults: LIVE_PAGE_SIZE,
    }),
  );
  const fresh = store.filterUnknownIds(accountId, page.ids);
  if (fresh.length > 0) {
    const rows = yield* attempt(() => provider.getSummaries(accountId, fresh));
    // A concurrent sync may already have written a newer copy.
    const missing = new Set(store.filterUnknownIds(accountId, fresh));
    store.upsertMessages(
      accountId,
      rows.filter((message) => missing.has(message.id)),
    );
  }
  state.cursors.set(labelId, {
    pageToken: page.nextPageToken,
    exhausted: !page.nextPageToken || page.nextPageToken === cursor?.pageToken,
  });
});

function fill(source: Source) {
  const state = paging(source.accountId);
  const fiber = state.fills.start(source.labelId, fillPage(source, state));
  return Effect.map(Fiber.await(fiber), Exit.isSuccess);
}

/** A slow fill belongs to the mailbox. A reader can time out and join it again on its next page. */
export const pageWithLiveFill = Effect.fn("Mail.pageWithLiveFill")(function* (
  sources: Source[],
  maxResults: number,
  read: () => { messages: MessageSummary[]; hasMore: boolean },
) {
  const deadline = Date.now() + LIVE_BUDGET_MS;
  let page = read();
  while (!page.hasMore && page.messages.length < maxResults) {
    const left = deadline - Date.now();
    const pending = sources.filter(needsLive);
    if (left <= 0 || !pending.length) break;
    const fills = yield* Effect.forEach(pending, fill, { concurrency: 4 }).pipe(
      Effect.timeoutOption(left),
    );
    page = read();
    if (Option.isNone(fills) || !fills.value.every(Boolean)) break;
  }
  return { messages: page.messages, more: page.hasMore || sources.some(needsLive) };
});

const reconcile = Effect.fn("Mail.reconcileUnread")(function* (accountId: string, labelId: string) {
  const provider = findProvider(accountId);
  if (!provider?.listIds) return;
  const expected = store.getLabelUnread(accountId, labelId);
  if (!expected || store.countUnreadForLabel(accountId, labelId) >= expected) return;
  // While triaging, the cache can legitimately be ahead of the provider's unread counter.
  if (hasPendingLabelWrites(accountId)) return;
  const state = paging(accountId);
  const last = state.checked.get(labelId);
  if (last !== undefined && Date.now() - last < RECONCILE_COOLDOWN_MS) return;
  state.checked.set(labelId, Date.now());
  const { ids } = yield* attempt(() =>
    provider.listIds!(accountId, {
      labelIds: [labelId, "UNREAD"],
      maxResults: Math.min(expected, 100),
      spamTrash: false,
    }),
  );
  if (!ids.length || hasPendingLabelWrites(accountId)) return;
  const rows = yield* attempt(() => provider.getSummaries(accountId, ids));
  if (rows.length && !hasPendingLabelWrites(accountId)) {
    store.upsertMessages(accountId, rows);
    broadcast("gmail:mail-changed");
  }
});

export function reconcileUnread(accountId: string, labelId: string) {
  paging(accountId).unread.start(
    labelId,
    supervised("Mail.reconcileUnread", reconcile(accountId, labelId)),
  );
}

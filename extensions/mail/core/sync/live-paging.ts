import * as Clock from "effect/Clock";
import { undisturbed } from "@otter/runtime/sql-client";
import type { MessageSummary } from "@otter/contracts/mail-model";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";

import { supervised } from "@otter/runtime/background";
import { backendState } from "@otter/runtime/scope";
import { broadcast } from "@otter/runtime/events";
import { jobsByKey } from "@otter/runtime/jobs";
import { findProvider, isSignedIn } from "../providers/index.ts";
import { mailActivity } from "../activity.ts";
import * as store from "../storage/mail-store.ts";
import { hasPendingLabelWrites } from "../storage/pending-label-writes.ts";

const LIVE_BUDGET_MS = 2500;
const LIVE_PAGE_SIZE = 50;
const RECONCILE_COOLDOWN_MS = 60_000;

type Source = { accountId: string; labelId: string | null };
type Cursor = { pageToken?: string; exhausted: boolean };

function mailbox(accountId: string) {
  return {
    owner: mailActivity(accountId),
    cursors: new Map<string | null, Cursor>(),
    fills: jobsByKey<string | null, void, Error>(),
    unread: jobsByKey<string, void, Error>(),
    checked: new Map<string, number>(),
  };
}

type Paging = ReturnType<typeof mailbox>;
type LiveSource = Source & { state: Paging };
const mailboxes = backendState(() => new Map<string, Paging>());

function paging(accountId: string) {
  const prior = mailboxes.current().get(accountId);
  if (prior?.owner.current()) return prior;
  if (prior) forgetLiveCursors(accountId);
  const state = mailbox(accountId);
  mailboxes.current().set(accountId, state);
  return state;
}

function current(state: Paging) {
  return state.owner.current() && mailboxes.current().get(state.owner.accountId) === state;
}

export function forgetLiveCursors(accountId: string) {
  const state = mailboxes.current().get(accountId);
  if (!state) return;
  mailboxes.current().delete(accountId);
  state.fills.cancelAll();
  state.unread.cancelAll();
}

export function stopPaging() {
  for (const id of mailboxes.current().keys()) forgetLiveCursors(id);
}

const needsLive = Effect.fnUntraced(function* ({ accountId, labelId, state }: LiveSource) {
  if (!current(state) || !isSignedIn(accountId) || !findProvider(accountId)?.listIds) return false;
  return (
    !(yield* store.getSyncState(accountId)).fullSyncDone && !state.cursors.get(labelId)?.exhausted
  );
});

const fillPage = Effect.fn("Mail.fillPage")(function* ({ accountId, labelId, state }: LiveSource) {
  if (!current(state)) return;
  const provider = findProvider(accountId);
  const cursor = state.cursors.get(labelId);
  if (cursor?.exhausted || !provider?.listIds) return;
  const page = yield* provider.listIds(accountId, {
    labelIds: labelId ? [labelId] : [],
    pageToken: cursor?.pageToken,
    maxResults: LIVE_PAGE_SIZE,
  });
  if (!current(state)) return;
  const fresh = yield* store.filterUnknownIds(accountId, page.ids);
  if (fresh.length > 0) {
    const rows = yield* provider.getSummaries(accountId, fresh);
    yield* undisturbed(
      Effect.gen(function* () {
        if (!current(state)) return;
        const missing = new Set(yield* store.filterUnknownIds(accountId, fresh));
        yield* store.upsertMessages(
          accountId,
          rows.filter((message) => missing.has(message.id)),
        );
      }),
    );
  }
  if (!current(state)) return;
  state.cursors.set(labelId, {
    pageToken: page.nextPageToken,
    exhausted: !page.nextPageToken || page.nextPageToken === cursor?.pageToken,
  });
});

const fill = Effect.fnUntraced(function* (source: LiveSource) {
  if (!current(source.state)) return false;
  const fiber = yield* source.state.fills.start(
    source.labelId,
    fillPage(source),
    source.state.owner.scope,
  );
  return Exit.isSuccess(yield* Fiber.await(fiber));
});

export const pageWithLiveFill = Effect.fn("Mail.pageWithLiveFill")(function* (
  sources: Source[],
  maxResults: number,
  read: () => Effect.Effect<{ messages: MessageSummary[]; hasMore: boolean }, Error>,
) {
  const deadline = (yield* Clock.currentTimeMillis) + LIVE_BUDGET_MS;
  const readers = sources.map((source) => ({ ...source, state: paging(source.accountId) }));
  let page = yield* read();
  while (!page.hasMore && page.messages.length < maxResults) {
    const left = deadline - (yield* Clock.currentTimeMillis);
    const pending = yield* Effect.filter(readers, needsLive);
    if (left <= 0 || !pending.length) break;
    const fills = yield* Effect.forEach(pending, fill, { concurrency: 4 }).pipe(
      Effect.timeoutOption(left),
    );
    if (readers.some(({ state }) => !current(state))) return { messages: [], more: false };
    page = yield* read();
    if (Option.isNone(fills) || !fills.value.every(Boolean)) break;
  }
  return {
    messages: page.messages,
    more: page.hasMore || (yield* Effect.filter(readers, needsLive)).length > 0,
  };
});

const reconcile = Effect.fn("Mail.reconcileUnread")(function* (state: Paging, labelId: string) {
  if (!current(state)) return;
  const { accountId } = state.owner;
  const provider = findProvider(accountId);
  if (!provider?.listIds) return;
  const expected = yield* store.getLabelUnread(accountId, labelId);
  if (!expected || (yield* store.countUnreadForLabel(accountId, labelId)) >= expected) return;
  if (hasPendingLabelWrites(accountId)) return;
  const last = state.checked.get(labelId);
  const now = yield* Clock.currentTimeMillis;
  if (last !== undefined && now - last < RECONCILE_COOLDOWN_MS) return;
  state.checked.set(labelId, now);
  const { ids } = yield* provider.listIds(accountId, {
    labelIds: [labelId, "UNREAD"],
    maxResults: Math.min(expected, 100),
    spamTrash: false,
  });
  if (!current(state) || !ids.length || hasPendingLabelWrites(accountId)) return;
  const rows = yield* provider.getSummaries(accountId, ids);
  yield* undisturbed(
    Effect.gen(function* () {
      if (current(state) && rows.length && !hasPendingLabelWrites(accountId)) {
        yield* store.upsertMessages(accountId, rows);
        broadcast("gmail:mail-changed");
      }
    }),
  );
});

export const reconcileUnread = Effect.fnUntraced(function* (accountId: string, labelId: string) {
  const state = paging(accountId);
  yield* state.unread.start(
    labelId,
    supervised("Mail.reconcileUnread", reconcile(state, labelId)),
    state.owner.scope,
  );
});

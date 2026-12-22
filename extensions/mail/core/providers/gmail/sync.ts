import { undisturbed } from "@otter/runtime/sql-client";
import * as Effect from "effect/Effect";
import { evaluate } from "@otter/runtime/effects";
import * as Result from "effect/Result";
import { mailActivity } from "../../activity.ts";
import type { MessageSummary } from "@otter/contracts/mail-model";
import { logger } from "@otter/runtime/logger";
import { platform } from "@otter/runtime/platform";
import { yieldThread } from "@otter/runtime/pool";
import { mailboxSession, mailboxState } from "@otter/runtime/connections/session";
import * as store from "../../storage/mail-store.ts";
import { SyncCancelled, type SyncContext } from "../provider.ts";
import { listDraftIds } from "./drafts.ts";
import { describeError } from "./errors.ts";
import {
  getProfile,
  isHistoryExpiredError,
  listHistory,
  type GmailHistoryPage,
} from "./history.ts";
import { fillOverImap } from "./imap-fill.ts";
import { listLabelNames, listLabels } from "./labels.ts";
import { listAllIds, listMessageIdsPage } from "./listing.ts";
import { fetchMessagesForIds, fetchMetadataForIds } from "./messages.ts";
const forEachPage = Effect.fnUntraced(function* <A extends { nextPageToken?: string | null }>(
  accountId: string,
  read: (token?: string) => Effect.Effect<A, Error>,
  visit: (page: A) => Effect.Effect<void, Error>,
  token?: string,
) {
  const active = evaluate(mailActivity(accountId).assertActive);
  const seen = new Set<string>();
  do {
    yield* active;
    if (token) seen.add(token);
    const page = yield* read(token);
    yield* active;
    token = page.nextPageToken ?? undefined;
    if (token && seen.has(token))
      return yield* Effect.fail(new Error("Gmail repeated a page token."));
    yield* visit(page);
  } while (token);
});

// Kept in kv, so a backfill survives quitting and picks up where it stopped.
const seedKey = (accountId: string) => `fullSyncSeed:${accountId}`;
const cursorKey = (accountId: string) => `fullSyncCursor:${accountId}`;
const refreshKey = (accountId: string) => `fullSyncRefresh:${accountId}`;
const replayKey = (accountId: string) => `replayFrom:${accountId}`;
const spamTrashKey = (accountId: string) => `spamTrashBackfilled:${accountId}`;
const lastRefresh = mailboxState(() => ({ labelsAt: 0, labelsDirty: true, draftsAt: 0 }));

export const syncGmail = Effect.fnUntraced(function* (
  accountId: string,
  ctx: SyncContext,
): Effect.fn.Return<void, Error> {
  yield* evaluate(() => ctx.update({ phase: "incremental" }));
  let historyId = (yield* store.getSyncState(accountId)).historyId;
  if (!historyId) {
    // A new mailbox. Labels first — the sidebar and message chips depend on
    // them; then the feed starts now, and a backfill lists what came before.
    yield* evaluate(() => ctx.update({ phase: "labels" }));
    if (yield* refreshLabels(accountId, true, ctx)) yield* evaluate(() => ctx.bumpRevision());
    historyId = yield* startFeed(accountId, ctx);
  }

  const delta = yield* incrementalSync(accountId, historyId, ctx);
  yield* evaluate(ctx.assertActive);
  if (yield* refreshLabels(accountId, delta.changed, ctx))
    yield* evaluate(() => ctx.bumpRevision());
  yield* ctx.newMail(delta.added);
  yield* evaluate(ctx.assertActive);
  yield* learnDraftIds(accountId, delta.changed, ctx);
});

export const needsBackfill = Effect.fnUntraced(function* (accountId: string) {
  return (
    !(yield* store.getSyncState(accountId)).fullSyncDone ||
    (yield* store.getKv(refreshKey(accountId))) === "1" ||
    (yield* store.getKv(spamTrashKey(accountId))) !== "1"
  );
});

export const backfillGmail = Effect.fnUntraced(function* (
  accountId: string,
  ctx: SyncContext,
): Effect.fn.Return<void, Error> {
  // The feed starts first (syncGmail), so nothing is missed meanwhile.
  if (!(yield* store.getSyncState(accountId)).historyId) return;
  if ((yield* store.getKv(refreshKey(accountId))) === "1") yield* refreshMailbox(accountId, ctx);
  else if (!(yield* store.getSyncState(accountId)).fullSyncDone) yield* fillMailbox(accountId, ctx);
  yield* evaluate(ctx.assertActive);
  if ((yield* store.getKv(spamTrashKey(accountId))) !== "1")
    yield* backfillSpamTrash(accountId, ctx);
});

const startFeed = Effect.fnUntraced(function* (
  accountId: string,
  ctx: SyncContext,
): Effect.fn.Return<string, Error> {
  const seed = (yield* getProfile(accountId)).historyId;
  if (!seed)
    return yield* Effect.fail(new Error("Gmail didn't say where the mailbox's history starts."));
  yield* undisturbed(
    Effect.andThen(
      evaluate(ctx.assertActive),
      store.setSyncCheckpoint(accountId, { historyId: seed }, { [seedKey(accountId)]: seed }),
    ),
  );
  return seed;
});

const finishBackfill = Effect.fnUntraced(function* (accountId: string) {
  const seed = yield* store.getKv(seedKey(accountId));
  yield* store.setSyncCheckpoint(
    accountId,
    { fullSyncDone: true },
    {
      ...(seed ? { [replayKey(accountId)]: seed } : {}),
      [seedKey(accountId)]: "",
      [cursorKey(accountId)]: "",
      [refreshKey(accountId)]: "",
    },
  );
}, undisturbed);

// Rows per write, with the thread let go between them: a hundred, with the search index, held
// it for tens of milliseconds. Each write stands on its own, so stopping between them is a
// resume like any other.
const WRITE_BATCH = 25;

/**
 * `new`: mail the labels' counts don't have yet, which moves them. A backfill's are in the
 * server's counts already.
 */
const fetchAndStore = Effect.fnUntraced(function* (
  accountId: string,
  ids: string[],
  ctx: SyncContext,
  mail: "new" | "uncached",
): Effect.fn.Return<MessageSummary[], Error> {
  const uncached = Effect.fnUntraced(function* <T extends MessageSummary>(fetched: T[]) {
    if (mail === "new") return fetched;
    const unknown = new Set(
      yield* store.filterUnknownIds(
        accountId,
        fetched.map((m) => m.id),
      ),
    );
    return fetched.filter((m) => unknown.has(m.id));
  });
  const counted = mail === "new";
  const write = Effect.fnUntraced(function* <T extends MessageSummary>(
    fetched: T[],
    upsert: (
      accountId: string,
      messages: T[],
      opts: { counted: boolean },
    ) => Effect.Effect<void, Error>,
  ) {
    yield* evaluate(ctx.assertActive);
    for (let i = 0; i < fetched.length; i += WRITE_BATCH) {
      if (i > 0) yield* Effect.promise(yieldThread);
      yield* undisturbed(
        Effect.gen(function* () {
          yield* evaluate(ctx.assertActive);
          yield* upsert(accountId, yield* uncached(fetched.slice(i, i + WRITE_BATCH)), { counted });
        }),
      );
    }
    return fetched;
  });
  return platform().offlineDownloads
    ? yield* write(yield* fetchMessagesForIds(accountId, ids), store.upsertMessageDetails)
    : yield* write(yield* fetchMetadataForIds(accountId, ids), store.upsertMessages);
});

const LABEL_DETAIL_MIN_GAP_MS = 60_000;
const LABEL_DETAIL_MAX_AGE_MS = 10 * 60_000;

const refreshLabels = Effect.fnUntraced(function* (
  accountId: string,
  mailChanged: boolean,
  ctx: SyncContext,
): Effect.fn.Return<boolean, Error> {
  const state = lastRefresh(mailboxSession(accountId));
  if (mailChanged) state.labelsDirty = true;
  const age = Date.now() - state.labelsAt;
  let due = age > LABEL_DETAIL_MAX_AGE_MS || (state.labelsDirty && age > LABEL_DETAIL_MIN_GAP_MS);
  if (!due) {
    const names = yield* listLabelNames(accountId);
    yield* evaluate(ctx.assertActive);
    const cached = new Map((yield* store.getLabels(accountId)).map((l) => [l.id, l.name]));
    due = names.length !== cached.size || names.some((l) => cached.get(l.id) !== l.name);
  }
  if (!due) return false;
  const labels = yield* listLabels(accountId);
  yield* undisturbed(
    Effect.andThen(evaluate(ctx.assertActive), store.upsertLabels(accountId, labels)),
  );
  state.labelsAt = Date.now();
  state.labelsDirty = false;
  return true;
});

const META_CHUNK = 100;

/**
 * The first sync of a mailbox. On the Mac, over IMAP (every row in seconds),
 * then the category labels IMAP doesn't carry.
 *
 * Otherwise through the API: the newest page of the inbox, then the whole
 * mailbox newest first (Spam and Trash after it: backfillSpamTrash), caching
 * what isn't cached yet, 100 messages at a time so lists fill in steadily.
 * Resumable: the page cursor is kept after every page, so a failure (rate
 * limits, sleep, quit) continues where it stopped instead of starting over.
 */
const fillMailbox = Effect.fnUntraced(function* (
  accountId: string,
  ctx: SyncContext,
): Effect.fn.Return<void, Error> {
  if (platform().kind === "desktop") {
    const result = yield* Effect.result(
      Effect.gen(function* () {
        yield* fillOverImap(accountId, ctx);
        yield* evaluate(ctx.assertActive);
        yield* fillCategories(accountId, ctx);
        yield* undisturbed(
          Effect.gen(function* () {
            yield* evaluate(ctx.assertActive);
            yield* finishBackfill(accountId);
            yield* store.setKv(spamTrashKey(accountId), "1");
          }),
        );
      }),
    );
    if (Result.isSuccess(result)) return;
    if (result.failure instanceof SyncCancelled) return yield* Effect.fail(result.failure);
    yield* evaluate(ctx.assertActive);
    logger.info(
      "mail-sync",
      `filling ${accountId} through the API: ${describeError(result.failure)}`,
    );
  }

  const profile = yield* Effect.result(getProfile(accountId));
  if (Result.isFailure(profile) && profile.failure instanceof SyncCancelled)
    return yield* Effect.fail(profile.failure);
  const total = Result.isSuccess(profile) ? profile.success.messagesTotal || null : null;
  yield* evaluate(ctx.assertActive);
  const resume = (yield* store.getKv(cursorKey(accountId))) || undefined;
  let synced = yield* store.countAllMessages(accountId);
  yield* evaluate(() => ctx.update({ phase: "full", synced, total }));
  if (resume) logger.info("mail-sync", `full sync resuming for ${accountId} at ${synced}`);

  const inbox = yield* listMessageIdsPage(accountId, {
    labelIds: ["INBOX"],
    maxResults: 500,
    spamTrash: false,
  });
  yield* evaluate(ctx.assertActive);
  const inboxFresh = yield* store.filterUnknownIds(accountId, inbox.ids);
  for (let i = 0; i < inboxFresh.length; i += META_CHUNK) {
    synced += (yield* fetchAndStore(
      accountId,
      inboxFresh.slice(i, i + META_CHUNK),
      ctx,
      "uncached",
    )).length;
    yield* evaluate(() => ctx.update({ synced }));
    yield* evaluate(() => ctx.bumpRevision());
  }

  yield* forEachPage(
    accountId,
    (pageToken) =>
      listMessageIdsPage(accountId, { pageToken, spamTrash: false }).pipe(
        Effect.catchTag("GmailApiError", (err) =>
          !resume || pageToken !== resume || err.status !== 400
            ? Effect.fail(err)
            : Effect.gen(function* () {
                yield* undisturbed(
                  Effect.andThen(evaluate(ctx.assertActive), store.setKv(cursorKey(accountId), "")),
                );
                return yield* listMessageIdsPage(accountId, { spamTrash: false });
              }),
        ),
      ),
    (page) =>
      Effect.gen(function* () {
        yield* evaluate(ctx.assertActive);
        if (total === null && page.resultSizeEstimate)
          yield* evaluate(() => ctx.update({ total: page.resultSizeEstimate }));

        const fresh = yield* store.filterUnknownIds(accountId, page.ids);
        for (let i = 0; i < fresh.length; i += META_CHUNK) {
          synced += (yield* fetchAndStore(
            accountId,
            fresh.slice(i, i + META_CHUNK),
            ctx,
            "uncached",
          )).length;
          yield* evaluate(() => ctx.update({ synced }));
          yield* evaluate(() => ctx.bumpRevision());
        }

        yield* undisturbed(
          Effect.andThen(
            evaluate(ctx.assertActive),
            store.setKv(cursorKey(accountId), page.nextPageToken ?? ""),
          ),
        );
      }),
    resume,
  );

  yield* undisturbed(Effect.andThen(evaluate(ctx.assertActive), finishBackfill(accountId)));
});

const applyChanges = Effect.fnUntraced(function* (
  accountId: string,
  changes: Iterable<store.HistoryOp[]>,
  ctx: SyncContext,
  { counted = true } = {},
): Effect.fn.Return<string[], Error> {
  const unknown = new Set<string>();
  let batch: store.HistoryOp[] = [];
  let rows = 0;
  const write = undisturbed(
    Effect.gen(function* () {
      yield* evaluate(ctx.assertActive);
      for (const op of batch) if (op.kind === "deleted") unknown.delete(op.id);
      for (const id of (yield* store.applyHistoryChanges(accountId, batch, {
        counted,
        keepPending: true,
      })).unknownIds) {
        unknown.add(id);
      }
    }),
  );
  for (const ops of changes) {
    if (rows === WRITE_BATCH) {
      yield* write;
      yield* Effect.promise(yieldThread);
      batch = [];
      rows = 0;
    }
    for (const op of ops) batch.push(op);
    rows++;
  }
  if (rows) yield* write;
  return [...unknown];
});

const fillCategories = Effect.fnUntraced(function* (
  accountId: string,
  ctx: SyncContext,
): Effect.fn.Return<void, Error> {
  for (const label of yield* store.getLabels(accountId)) {
    if (!label.id.startsWith("CATEGORY_")) continue;
    const ids = yield* listAllIds(accountId, label.id);
    yield* applyChanges(
      accountId,
      ids.map((id) => [{ kind: "labelsAdded", id, labelIds: [label.id] }]),
      ctx,
      { counted: false },
    );
    yield* undisturbed(
      Effect.andThen(evaluate(ctx.assertActive), store.recountLabels(accountId, [label.id])),
    );
  }
  yield* evaluate(() => ctx.bumpRevision());
});

/**
 * After the history feed expired, Gmail can't say what changed while we were
 * away, so the cache is compared with the mailbox by listing ids (every
 * message's, then each label's) rather than re-reading every message: a page
 * of 500 ids costs what one message does. Cached mail gets its labels as
 * listed, mail Gmail no longer has is dropped, and what the cache lacks is
 * fetched.
 */
const refreshMailbox = Effect.fnUntraced(function* (
  accountId: string,
  ctx: SyncContext,
): Effect.fn.Return<void, Error> {
  logger.info("mail-sync", `comparing ${accountId} with Gmail's listings`);
  yield* evaluate(() => ctx.update({ phase: "full", synced: 0, total: null }));
  // What the cache held before listing; rows written after are the feed's,
  // newer than the listing.
  const cached = yield* store.getAllMessageLabels(accountId);
  const all = yield* listAllIds(accountId);
  yield* evaluate(() => ctx.update({ total: all.length }));
  const listed = new Set(all);
  const members = new Map<string, Set<string>>();
  for (const label of yield* store.getLabels(accountId)) {
    members.set(label.id, new Set(yield* listAllIds(accountId, label.id)));
  }

  yield* evaluate(ctx.assertActive);
  const changes: store.HistoryOp[][] = [];
  for (const [id, labelIds] of cached) {
    if (!listed.has(id)) {
      changes.push([{ kind: "deleted", id }]);
      continue;
    }
    const has = new Set(labelIds);
    const add: string[] = [];
    for (const [label, ids] of members) {
      if (ids.has(id) && !has.has(label)) add.push(label);
    }
    const remove = labelIds.filter((l) => members.get(l)?.has(id) === false);
    const ops: store.HistoryOp[] = [];
    if (add.length) ops.push({ kind: "labelsAdded", id, labelIds: add });
    if (remove.length) ops.push({ kind: "labelsRemoved", id, labelIds: remove });
    if (ops.length) changes.push(ops);
  }
  // Gmail's counts were read before this listing: the cache's labels decide them.
  yield* applyChanges(accountId, changes, ctx, { counted: false });
  if (changes.length > 0) {
    const touched = new Set<string>();
    for (const ops of changes) {
      for (const op of ops) {
        for (const label of cached.get(op.id) ?? []) touched.add(label);
        if (op.kind !== "deleted") for (const label of op.labelIds) touched.add(label);
      }
    }
    yield* undisturbed(
      Effect.andThen(evaluate(ctx.assertActive), store.recountLabels(accountId, [...touched])),
    );
    yield* evaluate(() => ctx.bumpRevision());
  }
  logger.info("mail-sync", `${changes.length} messages changed comparing ${accountId}`);

  const missing = all.filter((id) => !cached.has(id));
  let synced = all.length - missing.length;
  yield* evaluate(() => ctx.update({ synced }));
  for (let i = 0; i < missing.length; i += META_CHUNK) {
    synced += (yield* fetchAndStore(accountId, missing.slice(i, i + META_CHUNK), ctx, "uncached"))
      .length;
    yield* evaluate(() => ctx.update({ synced }));
    yield* evaluate(() => ctx.bumpRevision());
  }

  yield* evaluate(ctx.assertActive);
  yield* finishBackfill(accountId);
});

const DRAFT_CHECK_MAX_AGE_MS = 10 * 60_000;

/**
 * One cheap drafts.list: records each cached draft's id (opening a draft then
 * needs no Gmail lookup) and removes stale local draft rows — every draft
 * edit mints a new message id, so older copies (and drafts sent or deleted
 * elsewhere) would otherwise linger in Drafts and its count. Runs when the
 * history feed reported changes (drafts show up there) or every 10 minutes.
 */
const learnDraftIds = Effect.fnUntraced(function* (
  accountId: string,
  mailChanged: boolean,
  ctx: SyncContext,
): Effect.fn.Return<void, Error> {
  const state = lastRefresh(mailboxSession(accountId));
  const recent = Date.now() - state.draftsAt < DRAFT_CHECK_MAX_AGE_MS;
  if (!mailChanged && recent) return;
  const local = yield* store.getMessageIdsForLabel(accountId, "DRAFT");
  if (!local.length && (recent || !(yield* store.getSyncState(accountId)).fullSyncDone)) return;
  const result = yield* Effect.result(
    Effect.gen(function* () {
      const listedAt = Date.now();
      const { drafts, complete } = yield* listDraftIds(accountId);
      yield* evaluate(ctx.assertActive);
      state.draftsAt = listedAt;
      if ((yield* store.getSyncState(accountId)).fullSyncDone) {
        const missing = yield* store.filterUnknownIds(
          accountId,
          drafts.map((d) => d.messageId),
        );
        if (missing.length) {
          yield* fetchAndStore(accountId, missing, ctx, "uncached");
          yield* evaluate(ctx.assertActive);
          yield* evaluate(() => ctx.bumpRevision());
        }
      }
      yield* undisturbed(
        Effect.gen(function* () {
          yield* evaluate(ctx.assertActive);
          for (const d of drafts) yield* store.setDraftId(accountId, d.messageId, d.draftId);
          if (complete) {
            const current = new Set(drafts.map((d) => d.messageId));
            const stale = (yield* store.getMessageDates(accountId, local))
              .filter((m) => !current.has(m.id) && m.date < listedAt - 60_000)
              .map((m) => m.id);
            for (const id of stale) {
              const labels = yield* store.getMessageLabelIds(accountId, id);
              if (
                labels?.includes("DRAFT") &&
                !labels.includes("TRASH") &&
                !labels.includes("SPAM")
              )
                yield* store.deleteMessage(accountId, id);
            }
            if (stale.length > 0) {
              logger.info("mail-sync", `removed ${stale.length} stale draft rows`);
              yield* evaluate(() => ctx.bumpRevision());
            }
          }
        }),
      );
    }),
  );
  if (Result.isFailure(result)) {
    const err = result.failure;
    if (err instanceof SyncCancelled) return yield* Effect.fail(err);
    logger.info("mail-sync", `draft id refresh skipped: ${describeError(err)}`);
  }
});

const backfillSpamTrash = Effect.fnUntraced(function* (
  accountId: string,
  ctx: SyncContext,
): Effect.fn.Return<void, Error> {
  for (const labelId of ["SPAM", "TRASH"]) {
    yield* forEachPage(
      accountId,
      (pageToken) => listMessageIdsPage(accountId, { pageToken, labelIds: [labelId] }),
      (page) =>
        Effect.gen(function* () {
          yield* evaluate(ctx.assertActive);
          const fresh = yield* store.filterUnknownIds(accountId, page.ids);
          if (fresh.length > 0) {
            yield* fetchAndStore(accountId, fresh, ctx, "uncached");
            yield* evaluate(() => ctx.bumpRevision());
          }
        }),
    );
  }
  yield* undisturbed(
    Effect.andThen(evaluate(ctx.assertActive), store.setKv(spamTrashKey(accountId), "1")),
  );
  logger.info("mail-sync", `spam/trash backfill done for ${accountId}`);
});

type HistoryDelta = {
  latestHistoryId: string;
  addedIds: Set<string>;
  opsByMessage: Map<string, store.HistoryOp[]>;
};
type HistoryEntry = NonNullable<GmailHistoryPage["history"]>[number];

const historyOps = (entry: HistoryEntry): store.HistoryOp[] => [
  ...(entry.messagesDeleted ?? []).map(({ message: { id } }) => ({ kind: "deleted" as const, id })),
  ...(entry.labelsAdded ?? []).map(({ message: { id }, labelIds }) => ({
    kind: "labelsAdded" as const,
    id,
    labelIds,
  })),
  ...(entry.labelsRemoved ?? []).map(({ message: { id }, labelIds }) => ({
    kind: "labelsRemoved" as const,
    id,
    labelIds,
  })),
];

function followEntry({ addedIds, opsByMessage }: HistoryDelta, entry: HistoryEntry): void {
  for (const { message } of entry.messagesAdded ?? []) addedIds.add(message.id);
  for (const op of historyOps(entry)) {
    if (op.kind === "deleted") addedIds.delete(op.id);
    const ops = opsByMessage.get(op.id);
    if (ops) ops.push(op);
    else opsByMessage.set(op.id, [op]);
  }
}

const readWholeHistory = Effect.fnUntraced(function* (
  accountId: string,
  startHistoryId: string,
  ctx: SyncContext,
): Effect.fn.Return<HistoryDelta | "expired", Error> {
  const delta: HistoryDelta = {
    latestHistoryId: startHistoryId,
    addedIds: new Set(),
    opsByMessage: new Map(),
  };
  const result = yield* Effect.result(
    forEachPage(
      accountId,
      (token) => listHistory(accountId, startHistoryId, token),
      (page) =>
        evaluate(() => {
          ctx.assertActive();
          if (page.historyId) delta.latestHistoryId = page.historyId;
          for (const entry of page.history ?? []) followEntry(delta, entry);
        }),
    ),
  );
  if (Result.isFailure(result)) {
    if (isHistoryExpiredError(result.failure)) return "expired";
    return yield* Effect.fail(result.failure);
  }
  return delta;
});

const saveHistoryPosition = Effect.fnUntraced(function* (
  accountId: string,
  historyId: string,
  finishedReplay: string | null,
) {
  if (finishedReplay && (yield* store.getKv(replayKey(accountId))) === finishedReplay) {
    yield* store.setSyncCheckpoint(accountId, { historyId }, { [replayKey(accountId)]: "" });
  } else {
    yield* store.setSyncState(accountId, { historyId });
  }
}, undisturbed);

const incrementalSync = Effect.fnUntraced(function* (
  accountId: string,
  historyId: string,
  ctx: SyncContext,
): Effect.fn.Return<{ added: MessageSummary[]; changed: boolean }, Error> {
  yield* evaluate(() => ctx.update({ phase: "incremental", synced: 0 }));
  const replay = (yield* store.getKv(replayKey(accountId))) || null;
  const delta = yield* readWholeHistory(accountId, replay ?? historyId, ctx);
  yield* evaluate(ctx.assertActive);
  if (delta === "expired") {
    yield* restartFeed(accountId, ctx);
    return { added: [], changed: false };
  }

  const { addedIds, opsByMessage, latestHistoryId } = delta;
  const uncachedIds = yield* applyChanges(accountId, opsByMessage.values(), ctx);
  const toFetch = Effect.fnUntraced(function* (ids: string[]) {
    return replay ? yield* store.filterUnknownIds(accountId, ids) : ids;
  });
  const newIds = yield* toFetch([...addedIds]);
  const missedIds = yield* toFetch(uncachedIds.filter((id) => !addedIds.has(id)));
  const added = newIds.length > 0 ? yield* fetchAndStore(accountId, newIds, ctx, "new") : [];
  if (missedIds.length > 0) yield* fetchAndStore(accountId, missedIds, ctx, "uncached");
  const fetched = newIds.length + missedIds.length;
  if (fetched > 0) yield* evaluate(() => ctx.update({ synced: fetched }));

  const changed = opsByMessage.size > 0 || fetched > 0;
  yield* undisturbed(
    Effect.andThen(
      evaluate(ctx.assertActive),
      saveHistoryPosition(accountId, latestHistoryId, replay),
    ),
  );
  if (changed) yield* evaluate(() => ctx.bumpRevision());
  return { added, changed };
});

const restartFeed = Effect.fnUntraced(function* (
  accountId: string,
  ctx: SyncContext,
): Effect.fn.Return<void, Error> {
  logger.info("mail-sync", `history expired for ${accountId}; refreshing the mailbox`);
  const { historyId } = yield* getProfile(accountId);
  if (!historyId)
    return yield* Effect.fail(new Error("Gmail didn't say where the mailbox's history starts."));
  yield* undisturbed(
    Effect.gen(function* () {
      yield* evaluate(ctx.assertActive);
      yield* store.setSyncCheckpoint(
        accountId,
        { historyId },
        {
          [seedKey(accountId)]: historyId,
          [replayKey(accountId)]: "",
          [refreshKey(accountId)]: "1",
        },
      );
    }),
  );
});

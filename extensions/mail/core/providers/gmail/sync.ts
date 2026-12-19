import type { MessageSummary } from "@otter/contracts/mail-model";
import { logger } from "@otter/runtime/logger";
import { platform } from "@otter/runtime/platform";
import { yieldThread } from "@otter/runtime/pool";
import { mailboxSession, mailboxState } from "@otter/runtime/connections/session";
import * as store from "../../storage/mail-store.ts";
import { SyncCancelled, type SyncContext } from "../provider.ts";
import { listDraftIds } from "./drafts.ts";
import { describeError, GmailApiError } from "./errors.ts";
import { getProfile, isHistoryExpiredError, listHistory } from "./history.ts";
import { fillOverImap } from "./imap-fill.ts";
import { listLabelNames, listLabels } from "./labels.ts";
import { listAllIds, listMessageIdsPage } from "./listing.ts";
import { fetchMessagesForIds, fetchMetadataForIds } from "./messages.ts";
import { gmailPages } from "./request.ts";

// Kept in kv, so a backfill survives quitting and picks up where it stopped.
const seedKey = (accountId: string) => `fullSyncSeed:${accountId}`;
const cursorKey = (accountId: string) => `fullSyncCursor:${accountId}`;
const refreshKey = (accountId: string) => `fullSyncRefresh:${accountId}`;
const replayKey = (accountId: string) => `replayFrom:${accountId}`;
const spamTrashKey = (accountId: string) => `spamTrashBackfilled:${accountId}`;
const lastRefresh = mailboxState(() => ({ labelsAt: 0, labelsDirty: true, draftsAt: 0 }));

export async function syncGmail(accountId: string, ctx: SyncContext): Promise<void> {
  ctx.update({ phase: "incremental" });
  let historyId = store.getSyncState(accountId).historyId;
  if (!historyId) {
    // A new mailbox. Labels first — the sidebar and message chips depend on
    // them; then the feed starts now, and a backfill lists what came before.
    ctx.update({ phase: "labels" });
    if (await refreshLabels(accountId, true, ctx)) ctx.bumpRevision();
    historyId = await startFeed(accountId, ctx);
  }

  const delta = await incrementalSync(accountId, historyId, ctx);
  ctx.assertActive();
  if (await refreshLabels(accountId, delta.changed, ctx)) ctx.bumpRevision();
  await ctx.newMail(delta.added);
  ctx.assertActive();
  await learnDraftIds(accountId, delta.changed, ctx);
}

export function needsBackfill(accountId: string): boolean {
  return (
    !store.getSyncState(accountId).fullSyncDone ||
    store.getKv(refreshKey(accountId)) === "1" ||
    store.getKv(spamTrashKey(accountId)) !== "1"
  );
}

export async function backfillGmail(accountId: string, ctx: SyncContext): Promise<void> {
  // The feed starts first (syncGmail), so nothing is missed meanwhile.
  if (!store.getSyncState(accountId).historyId) return;
  if (store.getKv(refreshKey(accountId)) === "1") await refreshMailbox(accountId, ctx);
  else if (!store.getSyncState(accountId).fullSyncDone) await fillMailbox(accountId, ctx);
  ctx.assertActive();
  if (store.getKv(spamTrashKey(accountId)) !== "1") await backfillSpamTrash(accountId, ctx);
}

async function startFeed(accountId: string, ctx: SyncContext): Promise<string> {
  const seed = (await getProfile(accountId)).historyId;
  if (!seed) throw new Error("Gmail didn't say where the mailbox's history starts.");
  ctx.assertActive();
  store.setSyncCheckpoint(accountId, { historyId: seed }, { [seedKey(accountId)]: seed });
  return seed;
}

function finishBackfill(accountId: string): void {
  const seed = store.getKv(seedKey(accountId));
  store.setSyncCheckpoint(
    accountId,
    { fullSyncDone: true },
    {
      ...(seed ? { [replayKey(accountId)]: seed } : {}),
      [seedKey(accountId)]: "",
      [cursorKey(accountId)]: "",
      [refreshKey(accountId)]: "",
    },
  );
}

// Rows per write, with the thread let go between them: a hundred, with the search index, held
// it for tens of milliseconds. Each write stands on its own, so stopping between them is a
// resume like any other.
const WRITE_BATCH = 25;

/**
 * `new`: mail the labels' counts don't have yet, which moves them. A backfill's are in the
 * server's counts already.
 */
async function fetchAndStore(
  accountId: string,
  ids: string[],
  ctx: SyncContext,
  mail: "new" | "uncached",
): Promise<MessageSummary[]> {
  const uncached = <T extends MessageSummary>(fetched: T[]): T[] => {
    if (mail === "new") return fetched;
    const unknown = new Set(
      store.filterUnknownIds(
        accountId,
        fetched.map((m) => m.id),
      ),
    );
    return fetched.filter((m) => unknown.has(m.id));
  };
  const counted = mail === "new";
  const write = async <T extends MessageSummary>(
    fetched: T[],
    upsert: (accountId: string, messages: T[], opts: { counted: boolean }) => void,
  ) => {
    ctx.assertActive();
    for (let i = 0; i < fetched.length; i += WRITE_BATCH) {
      if (i > 0) {
        await yieldThread();
        ctx.assertActive();
      }
      upsert(accountId, uncached(fetched.slice(i, i + WRITE_BATCH)), { counted });
    }
    return fetched;
  };
  return platform().offlineDownloads
    ? write(await fetchMessagesForIds(accountId, ids), store.upsertMessageDetails)
    : write(await fetchMetadataForIds(accountId, ids), store.upsertMessages);
}

const LABEL_DETAIL_MIN_GAP_MS = 60_000;
const LABEL_DETAIL_MAX_AGE_MS = 10 * 60_000;

async function refreshLabels(
  accountId: string,
  mailChanged: boolean,
  ctx: SyncContext,
): Promise<boolean> {
  const state = lastRefresh(mailboxSession(accountId));
  if (mailChanged) state.labelsDirty = true;
  const age = Date.now() - state.labelsAt;
  let due = age > LABEL_DETAIL_MAX_AGE_MS || (state.labelsDirty && age > LABEL_DETAIL_MIN_GAP_MS);
  if (!due) {
    const names = await listLabelNames(accountId, "sync");
    ctx.assertActive();
    const cached = new Map(store.getLabels(accountId).map((l) => [l.id, l.name]));
    due = names.length !== cached.size || names.some((l) => cached.get(l.id) !== l.name);
  }
  if (!due) return false;
  const labels = await listLabels(accountId, "sync");
  ctx.assertActive();
  store.upsertLabels(accountId, labels);
  state.labelsAt = Date.now();
  state.labelsDirty = false;
  return true;
}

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
async function fillMailbox(accountId: string, ctx: SyncContext): Promise<void> {
  if (platform().kind === "desktop") {
    try {
      await fillOverImap(accountId, ctx);
      ctx.assertActive();
      await fillCategories(accountId, ctx);
      ctx.assertActive();
      finishBackfill(accountId);
      store.setKv(spamTrashKey(accountId), "1");
      return;
    } catch (err) {
      if (err instanceof SyncCancelled) throw err;
      ctx.assertActive();
      logger.info("mail-sync", `filling ${accountId} through the API: ${describeError(err)}`);
    }
  }

  let total: number | null = null;
  try {
    total = (await getProfile(accountId)).messagesTotal || null;
  } catch (error) {
    if (error instanceof SyncCancelled) throw error;
  }
  ctx.assertActive();
  const resume = store.getKv(cursorKey(accountId)) || undefined;
  let synced = store.countAllMessages(accountId);
  ctx.update({ phase: "full", synced, total });
  if (resume) logger.info("mail-sync", `full sync resuming for ${accountId} at ${synced}`);

  const inbox = await listMessageIdsPage(accountId, {
    labelIds: ["INBOX"],
    maxResults: 500,
    spamTrash: false,
  });
  ctx.assertActive();
  const inboxFresh = store.filterUnknownIds(accountId, inbox.ids);
  for (let i = 0; i < inboxFresh.length; i += META_CHUNK) {
    synced += (await fetchAndStore(accountId, inboxFresh.slice(i, i + META_CHUNK), ctx, "uncached"))
      .length;
    ctx.update({ synced });
    ctx.bumpRevision();
  }

  const pages = gmailPages(
    accountId,
    async (pageToken) => {
      try {
        return await listMessageIdsPage(accountId, { pageToken, spamTrash: false });
      } catch (err) {
        if (
          !resume ||
          pageToken !== resume ||
          !(err instanceof GmailApiError) ||
          err.status !== 400
        )
          throw err;
        ctx.assertActive();
        store.setKv(cursorKey(accountId), "");
        return listMessageIdsPage(accountId, { spamTrash: false });
      }
    },
    resume,
  );
  for await (const page of pages) {
    ctx.assertActive();
    if (total === null && page.resultSizeEstimate) ctx.update({ total: page.resultSizeEstimate });

    const fresh = store.filterUnknownIds(accountId, page.ids);
    for (let i = 0; i < fresh.length; i += META_CHUNK) {
      synced += (await fetchAndStore(accountId, fresh.slice(i, i + META_CHUNK), ctx, "uncached"))
        .length;
      ctx.update({ synced });
      ctx.bumpRevision();
    }

    ctx.assertActive();
    store.setKv(cursorKey(accountId), page.nextPageToken ?? "");
  }

  ctx.assertActive();
  finishBackfill(accountId);
}

async function applyChanges(
  accountId: string,
  changes: Iterable<store.HistoryOp[]>,
  ctx: SyncContext,
  { counted = true } = {},
): Promise<string[]> {
  const unknown = new Set<string>();
  let batch: store.HistoryOp[] = [];
  let rows = 0;
  const write = () => {
    ctx.assertActive();
    for (const op of batch) if (op.kind === "deleted") unknown.delete(op.id);
    for (const id of store.applyHistoryChanges(accountId, batch, { counted, keepPending: true })
      .unknownIds) {
      unknown.add(id);
    }
  };
  for (const ops of changes) {
    if (rows === WRITE_BATCH) {
      write();
      await yieldThread();
      batch = [];
      rows = 0;
    }
    for (const op of ops) batch.push(op);
    rows++;
  }
  if (rows) write();
  return [...unknown];
}

async function fillCategories(accountId: string, ctx: SyncContext): Promise<void> {
  for (const label of store.getLabels(accountId)) {
    if (!label.id.startsWith("CATEGORY_")) continue;
    const ids = await listAllIds(accountId, label.id);
    await applyChanges(
      accountId,
      ids.map((id) => [{ kind: "labelsAdded", id, labelIds: [label.id] }]),
      ctx,
      { counted: false },
    );
    ctx.assertActive();
    store.recountLabels(accountId, [label.id]);
  }
  ctx.bumpRevision();
}

/**
 * After the history feed expired, Gmail can't say what changed while we were
 * away, so the cache is compared with the mailbox by listing ids (every
 * message's, then each label's) rather than re-reading every message: a page
 * of 500 ids costs what one message does. Cached mail gets its labels as
 * listed, mail Gmail no longer has is dropped, and what the cache lacks is
 * fetched.
 */
async function refreshMailbox(accountId: string, ctx: SyncContext): Promise<void> {
  logger.info("mail-sync", `comparing ${accountId} with Gmail's listings`);
  ctx.update({ phase: "full", synced: 0, total: null });
  // What the cache held before listing; rows written after are the feed's,
  // newer than the listing.
  const cached = store.getAllMessageLabels(accountId);
  const all = await listAllIds(accountId);
  ctx.update({ total: all.length });
  const listed = new Set(all);
  const members = new Map<string, Set<string>>();
  for (const label of store.getLabels(accountId)) {
    members.set(label.id, new Set(await listAllIds(accountId, label.id)));
  }

  ctx.assertActive();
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
  await applyChanges(accountId, changes, ctx, { counted: false });
  if (changes.length > 0) {
    const touched = new Set<string>();
    for (const ops of changes) {
      for (const op of ops) {
        for (const label of cached.get(op.id) ?? []) touched.add(label);
        if (op.kind !== "deleted") for (const label of op.labelIds) touched.add(label);
      }
    }
    ctx.assertActive();
    store.recountLabels(accountId, [...touched]);
    ctx.bumpRevision();
  }
  logger.info("mail-sync", `${changes.length} messages changed comparing ${accountId}`);

  const missing = all.filter((id) => !cached.has(id));
  let synced = all.length - missing.length;
  ctx.update({ synced });
  for (let i = 0; i < missing.length; i += META_CHUNK) {
    synced += (await fetchAndStore(accountId, missing.slice(i, i + META_CHUNK), ctx, "uncached"))
      .length;
    ctx.update({ synced });
    ctx.bumpRevision();
  }

  ctx.assertActive();
  finishBackfill(accountId);
}

const DRAFT_CHECK_MAX_AGE_MS = 10 * 60_000;

/**
 * One cheap drafts.list: records each cached draft's id (opening a draft then
 * needs no Gmail lookup) and removes stale local draft rows — every draft
 * edit mints a new message id, so older copies (and drafts sent or deleted
 * elsewhere) would otherwise linger in Drafts and its count. Runs when the
 * history feed reported changes (drafts show up there) or every 10 minutes.
 */
async function learnDraftIds(
  accountId: string,
  mailChanged: boolean,
  ctx: SyncContext,
): Promise<void> {
  const state = lastRefresh(mailboxSession(accountId));
  const recent = Date.now() - state.draftsAt < DRAFT_CHECK_MAX_AGE_MS;
  if (!mailChanged && recent) return;
  const local = store.getMessageIdsForLabel(accountId, "DRAFT");
  if (!local.length && (recent || !store.getSyncState(accountId).fullSyncDone)) return;
  try {
    const listedAt = Date.now();
    const { drafts, complete } = await listDraftIds(accountId);
    ctx.assertActive();
    state.draftsAt = listedAt;
    if (store.getSyncState(accountId).fullSyncDone) {
      const missing = store.filterUnknownIds(
        accountId,
        drafts.map((d) => d.messageId),
      );
      if (missing.length) {
        await fetchAndStore(accountId, missing, ctx, "uncached");
        ctx.assertActive();
        ctx.bumpRevision();
      }
    }
    for (const d of drafts) store.setDraftId(accountId, d.messageId, d.draftId);
    if (complete) {
      const current = new Set(drafts.map((d) => d.messageId));
      const stale = store
        .getMessageDates(accountId, local)
        .filter((m) => !current.has(m.id) && m.date < listedAt - 60_000)
        .map((m) => m.id);
      for (const id of stale) {
        const labels = store.getMessageLabelIds(accountId, id);
        if (labels?.includes("DRAFT") && !labels.includes("TRASH") && !labels.includes("SPAM"))
          store.deleteMessage(accountId, id);
      }
      if (stale.length > 0) {
        logger.info("mail-sync", `removed ${stale.length} stale draft rows`);
        ctx.bumpRevision();
      }
    }
  } catch (err) {
    if (err instanceof SyncCancelled) throw err;
    logger.info("mail-sync", `draft id refresh skipped: ${describeError(err)}`);
  }
}

async function backfillSpamTrash(accountId: string, ctx: SyncContext): Promise<void> {
  for (const labelId of ["SPAM", "TRASH"]) {
    const pages = gmailPages(accountId, (pageToken) =>
      listMessageIdsPage(accountId, { pageToken, labelIds: [labelId] }),
    );
    for await (const page of pages) {
      ctx.assertActive();
      const fresh = store.filterUnknownIds(accountId, page.ids);
      if (fresh.length > 0) {
        await fetchAndStore(accountId, fresh, ctx, "uncached");
        ctx.bumpRevision();
      }
    }
  }
  ctx.assertActive();
  store.setKv(spamTrashKey(accountId), "1");
  logger.info("mail-sync", `spam/trash backfill done for ${accountId}`);
}

/**
 * Replays the history feed since `historyId` (or since the seed of a backfill
 * that just finished). All pages are read before anything is written, so a
 * failure mid-feed leaves the cursor and cache untouched and the next run
 * replays the same delta. Returns the newly added messages and whether
 * anything changed.
 */
async function incrementalSync(
  accountId: string,
  historyId: string,
  ctx: SyncContext,
): Promise<{ added: MessageSummary[]; changed: boolean }> {
  ctx.update({ phase: "incremental", synced: 0 });

  const replay = store.getKv(replayKey(accountId)) || null;
  const startHistoryId = replay ?? historyId;
  const addedIds = new Set<string>();
  const byMessage = new Map<string, store.HistoryOp[]>();
  const addOp = (op: store.HistoryOp) => {
    const ops = byMessage.get(op.id);
    if (ops) ops.push(op);
    else byMessage.set(op.id, [op]);
  };
  let latestHistoryId = startHistoryId;

  try {
    const pages = gmailPages(accountId, (pageToken) =>
      listHistory(accountId, startHistoryId, pageToken),
    );
    for await (const page of pages) {
      ctx.assertActive();
      if (page.historyId) latestHistoryId = page.historyId;

      for (const entry of page.history ?? []) {
        for (const added of entry.messagesAdded ?? []) {
          addedIds.add(added.message.id);
        }
        for (const deleted of entry.messagesDeleted ?? []) {
          addOp({ kind: "deleted", id: deleted.message.id });
          addedIds.delete(deleted.message.id);
        }
        for (const change of entry.labelsAdded ?? []) {
          addOp({ kind: "labelsAdded", id: change.message.id, labelIds: change.labelIds });
        }
        for (const change of entry.labelsRemoved ?? []) {
          addOp({ kind: "labelsRemoved", id: change.message.id, labelIds: change.labelIds });
        }
      }
    }
  } catch (err) {
    // Gmail purges history older than ~1 week: what changed meanwhile can't be
    // replayed. Start the feed over from now, and let a backfill compare the
    // cache with the mailbox.
    if (isHistoryExpiredError(err)) {
      await restartFeed(accountId, ctx);
      return { added: [], changed: false };
    }
    throw err;
  }

  // Apply each message's final state together so a retry never replays its intermediate counts.
  const unknownIds = await applyChanges(accountId, byMessage.values(), ctx);

  // New mail, plus mail the feed changed that the cache doesn't have (an
  // earlier run missed it, or a backfill hasn't got to it): both fetched with
  // current labels. A replay only needs what isn't cached; the rest just got
  // its changes.
  // Only new mail moves the counts: the rest is older mail Gmail's counts already have.
  let fresh = [...addedIds];
  let older = unknownIds.filter((id) => !addedIds.has(id));
  if (replay) {
    fresh = store.filterUnknownIds(accountId, fresh);
    older = store.filterUnknownIds(accountId, older);
  }
  const ids = [...fresh, ...older];
  let added: MessageSummary[] = [];
  if (fresh.length > 0) added = await fetchAndStore(accountId, fresh, ctx, "new");
  if (older.length > 0) await fetchAndStore(accountId, older, ctx, "uncached");
  if (ids.length > 0) ctx.update({ synced: ids.length });

  const changed = byMessage.size > 0 || ids.length > 0;
  ctx.assertActive();
  if (replay && store.getKv(replayKey(accountId)) === replay) {
    store.setSyncCheckpoint(
      accountId,
      { historyId: latestHistoryId },
      { [replayKey(accountId)]: "" },
    );
  } else {
    store.setSyncState(accountId, { historyId: latestHistoryId });
  }
  if (changed) ctx.bumpRevision();
  return { added, changed };
}

async function restartFeed(accountId: string, ctx: SyncContext): Promise<void> {
  logger.info("mail-sync", `history expired for ${accountId}; refreshing the mailbox`);
  const { historyId } = await getProfile(accountId);
  if (!historyId) throw new Error("Gmail didn't say where the mailbox's history starts.");
  ctx.assertActive();
  store.setSyncCheckpoint(
    accountId,
    { historyId },
    { [seedKey(accountId)]: historyId, [replayKey(accountId)]: "", [refreshKey(accountId)]: "1" },
  );
}

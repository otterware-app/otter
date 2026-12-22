import { undisturbed } from "@otter/runtime/sql-client";
import * as G from "effect/SchemaGetter";
import * as Option from "effect/Option";
import { recordKey } from "@otter/contracts/formats";
import * as Effect from "effect/Effect";
import { evaluate } from "@otter/runtime/effects";
import * as Result from "effect/Result";
import * as S from "effect/Schema";
import { backendCache } from "@otter/runtime/cache";
// A delta removal can mean a move: look up the immutable message id before deleting its cached copy.

import { logger } from "@otter/runtime/logger";
import { yieldThread } from "@otter/runtime/pool";
import * as store from "../../storage/mail-store.ts";
import type { MessageSummary } from "@otter/contracts/mail-model";
import { hasPendingLabelWrites } from "../../storage/pending-label-writes.ts";
import { SyncCancelled, type SyncContext } from "../provider.ts";
import {
  FOLDER_PREFIX,
  isSyncedFolder,
  labelsOf,
  mailboxOf,
  loadMailbox,
  readMailbox,
  skippedFolderIds,
  type Folder,
  type Mailbox,
} from "./folders.ts";
import { askGraph, askGraphAll, isAccessDenied, type Page } from "@otter/runtime/connections/graph";
import { maybe, message, withId } from "./answers.ts";
import {
  findApiMessages,
  getApiMessages,
  REGULAR_ID_PREFIXES,
  SUMMARY_FIELDS,
  toImmutableIds,
  toSummary,
  type ApiMessage,
} from "./messages.ts";

const PAGE_SIZE = 100;
const WRITE_BATCH = 25;

const writeSummaries = Effect.fnUntraced(function* (
  accountId: string,
  summaries: MessageSummary[],
  ctx: SyncContext,
  counted = false,
): Effect.fn.Return<void, Error> {
  for (let i = 0; i < summaries.length; i += WRITE_BATCH) {
    if (i > 0) yield* Effect.promise(yieldThread);
    yield* undisturbed(
      Effect.andThen(
        evaluate(ctx.assertActive),
        store.upsertMessages(accountId, summaries.slice(i, i + WRITE_BATCH), { counted }),
      ),
    );
  }
});

const deltaPage = S.Struct({
  value: S.Union([
    S.mutable(S.Array(message)),
    S.Null.pipe(
      S.decodeTo(S.mutable(S.Array(S.Never)), {
        decode: G.transform((): never[] => []),
        encode: G.transform(() => null),
      }),
    ),
  ]).pipe(S.withDecodingDefaultType(Effect.sync(() => []))),
  "@odata.nextLink": maybe(S.String),
  "@odata.deltaLink": maybe(S.String),
});
const folderDelta = S.StructWithRest(
  S.Struct({
    link: S.String,
    done: S.Boolean,
    draftDates: S.optional(S.Boolean),
    label: S.optional(S.NullOr(S.String)),
    unlisted: S.optional(S.mutable(S.Array(S.String))),
  }),
  [S.Record(recordKey, S.Unknown)],
);
const readFolderDelta = S.decodeUnknownOption(folderDelta);

const deltaState = S.Record(recordKey, S.Unknown);
const decodeDeltaState = S.decodeUnknownOption(S.fromJsonString(deltaState));

type FolderDelta = typeof folderDelta.Type;
type DeltaState = Record<string, unknown>;

const deltaKey = (accountId: string) => `outlookDelta:${accountId}`;
const peekedKey = (accountId: string) => `outlookPeeked:${accountId}`;

const readDelta = Effect.fnUntraced(function* (accountId: string) {
  return Option.getOrElse(decodeDeltaState(yield* store.getKv(deltaKey(accountId))), () => ({}));
});

const writeDelta = Effect.fnUntraced(function* (accountId: string, state: DeltaState) {
  yield* store.setKv(deltaKey(accountId), JSON.stringify(state));
}, undisturbed);

const deltaFor = (state: DeltaState, folderId: string) =>
  Option.getOrUndefined(readFolderDelta(state[folderId]));

const setFolderDelta = Effect.fnUntraced(function* (
  accountId: string,
  folderId: string,
  delta: FolderDelta,
) {
  const state: DeltaState = yield* readDelta(accountId);
  state[folderId] = { ...deltaFor(state, folderId), ...delta };
  yield* writeDelta(accountId, state);
}, undisturbed);

/**
 * Folders Outlook won't let this sign-in read (a locked system folder, say),
 * skipped for a while rather than taken for a sign-out: the rest of the
 * mailbox keeps syncing. The inbox refusing, or a 401, still means signed out.
 */
const REFUSED_RETRY_MS = 60 * 60_000;
const refused = backendCache(() => new Map<string, number>());
const refusedKey = (accountId: string, folderId: string) => `${accountId}\n${folderId}`;
const isRefused = (accountId: string, folderId: string) =>
  Date.now() < (refused().get(refusedKey(accountId, folderId)) ?? 0);

/** Whether `err`, from reading the folder itself, was Outlook refusing it; then it's skipped. */
function refuse(accountId: string, folder: Folder, mailbox: Mailbox, err: unknown): boolean {
  if (!isAccessDenied(err) || folder.id === mailbox.wellKnown.inbox) return false;
  logger.warn("outlook-sync", `Outlook refused a folder of ${accountId}; skipping it for now`, {
    folder: folder.name,
    error: (err as Error).message,
  });
  refused().set(refusedKey(accountId, folder.id), Date.now() + REFUSED_RETRY_MS);
  return true;
}

const firstDelta = (folderId: string) =>
  `/me/mailFolders/${encodeURIComponent(folderId)}/messages/delta?$select=${SUMMARY_FIELDS}`;

export function forgetOutlookSync(accountId: string): void {
  folderRefresh().delete(accountId);
  for (const key of refused().keys()) if (key.startsWith(`${accountId}\n`)) refused().delete(key);
}

// The folder tree (names, Outlook's counts) and categories take a few
// requests: re-read when mail changed (at most every 30 seconds) and every 2
// minutes, so folders and categories made elsewhere show up soon.

const FOLDERS_MIN_GAP_MS = 30_000;
const FOLDERS_MAX_AGE_MS = 2 * 60_000;
const folderRefresh = backendCache(() => new Map<string, { at: number; dirty: boolean }>());

const refreshFolders = Effect.fnUntraced(function* (
  accountId: string,
  mailChanged: boolean,
  ctx: SyncContext,
  force = false,
): Effect.fn.Return<Mailbox, Error> {
  const before = yield* loadMailbox(accountId);
  let state = folderRefresh().get(accountId);
  if (!state) folderRefresh().set(accountId, (state = { at: 0, dirty: true }));
  if (mailChanged) state.dirty = true;
  const age = Date.now() - state.at;
  if (!force && before && age < FOLDERS_MAX_AGE_MS && !(state.dirty && age > FOLDERS_MIN_GAP_MS)) {
    return before;
  }
  const mailbox = yield* readMailbox(accountId, undefined, ctx.assertActive);
  yield* undisturbed(
    Effect.gen(function* () {
      yield* evaluate(ctx.assertActive);
      state.at = Date.now();
      state.dirty = false;
      yield* followFolderChanges(accountId, before, mailbox);
      yield* store.upsertLabels(accountId, yield* labelsOf(accountId, mailbox));
      yield* evaluate(() => ctx.bumpRevision());
    }),
  );
  return mailbox;
});

const followFolderChanges = Effect.fnUntraced(function* (
  accountId: string,
  before: Mailbox | null,
  after: Mailbox,
) {
  if (!before) return;
  const now = new Set(after.folders.map((f) => f.id));
  const delta: DeltaState = yield* readDelta(accountId);
  for (const folder of before.folders) {
    if (now.has(folder.id)) continue;
    delete delta[folder.id];
    if (folder.labelId?.startsWith(FOLDER_PREFIX)) {
      const ids = yield* store.getMessageIdsForLabel(accountId, folder.labelId);
      yield* store.applyHistoryChanges(
        accountId,
        ids.map((id) => ({ kind: "deleted", id })),
      );
    }
  }
  yield* writeDelta(accountId, delta);
}, undisturbed);

/**
 * A folder whose label changed (moved into Deleted Items, say, or the
 * Archive, which had none before ARCHIVE) moves its cached mail to the new
 * label. The cache can't tell which mail had none: Outlook lists the folder.
 */
const relabelFolders = Effect.fnUntraced(function* (
  accountId: string,
  mailbox: Mailbox,
  ctx: SyncContext,
) {
  for (const folder of mailbox.folders) {
    const state = deltaFor(yield* readDelta(accountId), folder.id);
    if (!state || isRefused(accountId, folder.id)) continue;
    // Listed before folders kept their label: only the Archive's has changed since.
    const had =
      state.label !== undefined
        ? state.label
        : folder.id === mailbox.wellKnown.archive
          ? null
          : folder.labelId;
    if (had !== folder.labelId) {
      const result = yield* Effect.result(
        askGraphAll(
          withId,
          accountId,
          `/me/mailFolders/${encodeURIComponent(folder.id)}/messages?$select=id&$top=500`,
        ),
      );
      if (Result.isFailure(result)) {
        yield* evaluate(ctx.assertActive);
        if (refuse(accountId, folder, mailbox, result.failure)) continue;
        return yield* Effect.fail(result.failure);
      }
      const ids = result.success;
      yield* undisturbed(
        Effect.gen(function* () {
          yield* evaluate(ctx.assertActive);
          yield* store.applyHistoryChanges(
            accountId,
            ids.flatMap(({ id }) => [
              ...(had ? [{ kind: "labelsRemoved" as const, id, labelIds: [had] }] : []),
              ...(folder.labelId
                ? [{ kind: "labelsAdded" as const, id, labelIds: [folder.labelId] }]
                : []),
            ]),
            { counted: false },
          );
          yield* store.recountLabels(
            accountId,
            [had, folder.labelId].filter((l) => l !== null),
          );
          yield* evaluate(() => ctx.bumpRevision());
        }),
      );
    }
    if (state.label !== folder.labelId) {
      yield* undisturbed(
        Effect.andThen(
          evaluate(ctx.assertActive),
          setFolderDelta(accountId, folder.id, { ...state, label: folder.labelId }),
        ),
      );
    }
  }
});

export const syncOutlook = Effect.fnUntraced(function* (
  accountId: string,
  ctx: SyncContext,
): Effect.fn.Return<void, Error> {
  const known = yield* loadMailbox(accountId);
  yield* evaluate(() => ctx.update({ phase: known ? "incremental" : "labels" }));
  const lastRead = folderRefresh().get(accountId)?.at;
  const mailbox = yield* refreshFolders(accountId, false, ctx);
  // Counts just read from Outlook already hold what the deltas below move them by: read them
  // again after, rather than count those changes twice.
  const readNow = folderRefresh().get(accountId)?.at !== lastRead;
  yield* relabelFolders(accountId, mailbox, ctx);
  yield* repairRegularIds(accountId, ctx);
  yield* evaluate(ctx.assertActive);
  yield* dropSkippedFolderMail(accountId, ctx);
  if ((yield* store.getKv(peekedKey(accountId))) !== "1") yield* peekInbox(accountId, mailbox, ctx);

  yield* evaluate(() => ctx.update({ phase: "incremental", synced: 0 }));
  const delta: DeltaState = yield* readDelta(accountId);
  const added: MessageSummary[] = [];
  let changed = false;
  for (const folder of mailbox.folders) {
    const state = deltaFor(delta, folder.id);
    // Delta links keep the old field selection. Re-list Drafts once to recover
    // previously collapsed siblings and date each by its own last modification.
    if (folder.labelId === "DRAFT" && state && !state.draftDates) {
      yield* undisturbed(
        Effect.gen(function* () {
          yield* evaluate(ctx.assertActive);
          yield* setFolderDelta(accountId, folder.id, {
            link: firstDelta(folder.id),
            done: false,
            draftDates: true,
            label: folder.labelId,
            unlisted: yield* store.getMessageIdsForLabel(accountId, "DRAFT"),
          });
        }),
      );
      continue;
    }
    if (!state?.done || isRefused(accountId, folder.id)) continue;
    const result = yield* followDelta(accountId, mailbox, folder, state.link, ctx);
    added.push(...result.added);
    changed ||= result.changed;
  }
  if (changed) {
    yield* evaluate(() => ctx.bumpRevision());
    yield* refreshFolders(accountId, true, ctx, readNow);
  }
  yield* ctx.newMail(added.filter((m) => m.labelIds.includes("INBOX")));
});

const peekInbox = Effect.fnUntraced(function* (
  accountId: string,
  mailbox: Mailbox,
  ctx: SyncContext,
): Effect.fn.Return<void, Error> {
  const inbox = mailbox.wellKnown.inbox!;
  const page = yield* askGraph(
    deltaPage,
    accountId,
    `/me/mailFolders/${encodeURIComponent(inbox)}/messages?$top=50&$orderby=receivedDateTime desc&$select=${SUMMARY_FIELDS}`,
  );
  yield* evaluate(ctx.assertActive);
  yield* writeSummaries(
    accountId,
    (page.value ?? []).map((m) => toSummary(accountId, m)),
    ctx,
  );
  yield* undisturbed(
    Effect.gen(function* () {
      yield* evaluate(ctx.assertActive);
      yield* store.recountLabels(accountId, ["INBOX", "UNREAD", "STARRED", "IMPORTANT"]);
      yield* store.setKv(peekedKey(accountId), "1");
    }),
  );
  yield* evaluate(() => ctx.bumpRevision());
});

/**
 * Replays a folder's delta from its link. Every page is read before anything
 * is written, so a failure midway leaves the link and the cache as they were
 * and the next run asks again.
 */
const followDelta = Effect.fnUntraced(function* (
  accountId: string,
  mailbox: Mailbox,
  folder: Folder,
  link: string,
  ctx: SyncContext,
): Effect.fn.Return<{ added: MessageSummary[]; changed: boolean }, Error> {
  const present: ApiMessage[] = [];
  const removed: string[] = [];
  let next: string | undefined = link;
  let deltaLink = link;
  while (next) {
    const result: Result.Result<Page<ApiMessage> | null, Error> = yield* Effect.result(
      askGraph(deltaPage, accountId, next, {
        prefer: [`odata.maxpagesize=${PAGE_SIZE}`],
      }).pipe(
        Effect.catchTag("GraphError", (error) =>
          error.status === 410 || /syncState|resync/i.test(error.code)
            ? Effect.succeed(null)
            : Effect.fail(error),
        ),
      ),
    );
    yield* evaluate(ctx.assertActive);
    if (Result.isFailure(result)) {
      if (refuse(accountId, folder, mailbox, result.failure)) return { added: [], changed: false };
      return yield* Effect.fail(result.failure);
    }
    if (!result.success) {
      logger.info("outlook-sync", `delta expired for a folder of ${accountId}; listing it again`);
      yield* undisturbed(
        Effect.gen(function* () {
          yield* evaluate(ctx.assertActive);
          yield* setFolderDelta(accountId, folder.id, {
            link: firstDelta(folder.id),
            done: false,
            draftDates: folder.labelId === "DRAFT" || undefined,
            label: folder.labelId,
            unlisted: folder.labelId
              ? yield* store.getMessageIdsForLabel(accountId, folder.labelId)
              : [],
          });
        }),
      );
      return { added: [], changed: false };
    }
    const page: Page<ApiMessage> = result.success;
    for (const message of page.value ?? []) {
      if (message["@removed"]) removed.push(message.id);
      else present.push(message);
    }
    next = page["@odata.nextLink"];
    if (page["@odata.deltaLink"]) deltaLink = page["@odata.deltaLink"];
  }

  yield* evaluate(ctx.assertActive);
  // Read/flag changes can carry only part of a message. Resolve the current
  // summaries in batches before replacing any cached headers or labels.
  const summaries = (yield* getApiMessages(
    accountId,
    [...new Set(present.map((m) => m.id))],
    SUMMARY_FIELDS,
    true,
  )).map((m) => toSummary(accountId, m));
  const presentIds = new Set(present.map((m) => m.id));
  const gone = removed.filter((id) => !presentIds.has(id));
  const ops: store.HistoryOp[] = [];
  const moved: MessageSummary[] = [];
  if (gone.length > 0) {
    const found = new Map(
      (yield* getApiMessages(accountId, gone, SUMMARY_FIELDS, true)).map((m) => [m.id, m]),
    );
    for (const id of gone) {
      const message = found.get(id);
      if (!message || !isSyncedFolder(accountId, message.parentFolderId)) {
        ops.push({ kind: "deleted", id });
      } else moved.push(toSummary(accountId, message));
    }
  }

  yield* evaluate(ctx.assertActive);
  const fresh = new Set(
    yield* store.filterUnknownIds(
      accountId,
      summaries.map((m) => m.id),
    ),
  );
  yield* writeSummaries(accountId, summaries, ctx, true);
  for (let i = 0; i < ops.length; i += WRITE_BATCH) {
    if (i > 0) yield* Effect.promise(yieldThread);
    yield* undisturbed(
      Effect.andThen(
        evaluate(ctx.assertActive),
        store.applyHistoryChanges(accountId, ops.slice(i, i + WRITE_BATCH)),
      ),
    );
  }
  yield* writeSummaries(accountId, moved, ctx, true);
  yield* undisturbed(
    Effect.gen(function* () {
      yield* evaluate(ctx.assertActive);
      yield* setFolderDelta(accountId, folder.id, {
        link: deltaLink,
        done: true,
      });
    }),
  );
  yield* evaluate(() => ctx.update({ synced: summaries.length }));
  return {
    added: summaries.filter((m) => fresh.has(m.id) && m.unread),
    changed: summaries.length > 0 || gone.length > 0,
  };
});

export const needsBackfill = Effect.fnUntraced(function* (accountId: string) {
  const mailbox = mailboxOf(accountId);
  if (!mailbox) return false;
  const delta: DeltaState = yield* readDelta(accountId);
  return mailbox.folders.some((f) => !deltaFor(delta, f.id)?.done && !isRefused(accountId, f.id));
});

type Listing = {
  accountId: string;
  mailbox: Mailbox;
  folder: Folder;
  progress: { synced: number };
  ctx: SyncContext;
};

const stillUnlisted = Effect.fnUntraced(function* (
  accountId: string,
  unlisted: string[],
  page: Page<ApiMessage>,
  summaries: MessageSummary[],
) {
  const listed = new Set(summaries.map((m) => m.id));
  const removed = (page.value ?? []).filter((m) => m["@removed"]).map((m) => m.id);
  const unknownRemoved = new Set(yield* store.filterUnknownIds(accountId, removed));
  return [
    ...new Set([
      ...unlisted.filter((id) => !listed.has(id)),
      ...removed.filter((id) => !unknownRemoved.has(id)),
    ]),
  ];
});

const listedSummaries = (accountId: string, page: Page<ApiMessage>): MessageSummary[] =>
  (page.value ?? [])
    .filter((m) => !m["@removed"] && isSyncedFolder(accountId, m.parentFolderId))
    .map((m) => toSummary(accountId, m));

const storeListedPage = Effect.fnUntraced(function* (
  listing: Listing,
  page: Page<ApiMessage>,
): Effect.fn.Return<void, Error> {
  const { accountId, folder, progress, ctx } = listing;
  const summaries = listedSummaries(accountId, page);
  const unknown = new Set(
    yield* store.filterUnknownIds(
      accountId,
      summaries.map((m) => m.id),
    ),
  );
  yield* writeSummaries(accountId, summaries, ctx);
  progress.synced += unknown.size;
  const next = page["@odata.nextLink"];
  const before = deltaFor(yield* readDelta(accountId), folder.id);
  const unlisted =
    before?.unlisted && (yield* stillUnlisted(accountId, before.unlisted, page, summaries));
  if (unlisted && !next) yield* reconcileUnlisted(accountId, unlisted, ctx);
  yield* undisturbed(
    Effect.gen(function* () {
      yield* evaluate(ctx.assertActive);
      yield* setFolderDelta(accountId, folder.id, {
        ...(before ?? { label: folder.labelId }),
        draftDates: folder.labelId === "DRAFT" || undefined,
        link: next ?? page["@odata.deltaLink"] ?? firstDelta(folder.id),
        done: !next,
        unlisted: next ? unlisted : undefined,
      });
    }),
  );
  yield* evaluate(() => ctx.update({ synced: progress.synced }));
  if (summaries.length > 0) yield* evaluate(() => ctx.bumpRevision());
});

const listFolder = Effect.fnUntraced(function* (
  listing: Listing,
): Effect.fn.Return<"listed" | "refused", Error> {
  const { accountId, mailbox, folder, ctx } = listing;
  if (isRefused(accountId, folder.id)) return "refused";
  const state = deltaFor(yield* readDelta(accountId), folder.id);
  if (state?.done) return "listed";
  let next: string | undefined = state?.link ?? firstDelta(folder.id);
  while (next) {
    const result: Result.Result<Page<ApiMessage>, Error> = yield* Effect.result(
      askGraph(deltaPage, accountId, next, {
        prefer: [`odata.maxpagesize=${PAGE_SIZE}`],
      }),
    );
    yield* evaluate(ctx.assertActive);
    if (Result.isFailure(result)) {
      if (!refuse(accountId, folder, mailbox, result.failure))
        return yield* Effect.fail(result.failure);
      return "refused";
    }
    const page: Page<ApiMessage> = result.success;
    yield* storeListedPage(listing, page);
    yield* evaluate(ctx.assertActive);
    next = page["@odata.nextLink"];
  }
  return "listed";
});

export const backfillOutlook = Effect.fnUntraced(function* (
  accountId: string,
  ctx: SyncContext,
): Effect.fn.Return<void, Error> {
  const mailbox = mailboxOf(accountId);
  if (!mailbox) return;
  const total = mailbox.folders.reduce((sum, f) => sum + f.total, 0);
  const progress = { synced: yield* store.countAllMessages(accountId) };
  yield* evaluate(() =>
    ctx.update({ phase: "full", synced: progress.synced, total: total || null }),
  );
  let complete = true;
  for (const folder of mailbox.folders) {
    const outcome = yield* listFolder({ accountId, mailbox, folder, progress, ctx });
    yield* evaluate(ctx.assertActive);
    if (outcome === "refused") complete = false;
  }
  yield* undisturbed(
    Effect.gen(function* () {
      yield* evaluate(ctx.assertActive);
      yield* store.recountLabels(
        accountId,
        (yield* labelsOf(accountId, mailbox)).map((l) => l.id),
      );
      yield* store.upsertLabels(accountId, yield* labelsOf(accountId, mailbox));
      if (complete) yield* store.setSyncState(accountId, { fullSyncDone: true });
    }),
  );
  yield* evaluate(() => ctx.bumpRevision());
  logger.info(
    "outlook-sync",
    `listed ${complete ? "every folder" : "the folders it may read"} of ${accountId}`,
  );
});

const reconcileUnlisted = Effect.fnUntraced(function* (
  accountId: string,
  ids: string[],
  ctx: SyncContext,
): Effect.fn.Return<void, Error> {
  if (ids.length === 0) return;
  const { found, gone } = yield* findApiMessages(accountId, ids);
  yield* undisturbed(
    Effect.gen(function* () {
      yield* evaluate(ctx.assertActive);
      const synced = found.filter((m) => isSyncedFolder(accountId, m.parentFolderId));
      const kept = new Set(synced.map((m) => m.id));
      yield* store.applyHistoryChanges(accountId, [
        ...gone.map((id) => ({ kind: "deleted" as const, id })),
        ...found
          .filter((m) => !kept.has(m.id))
          .map((m) => ({ kind: "deleted" as const, id: m.id })),
      ]);
      yield* store.upsertMessages(
        accountId,
        synced.map((m) => toSummary(accountId, m)),
      );
      yield* evaluate(() => ctx.bumpRevision());
    }),
  );
});

const repairRegularIds = Effect.fnUntraced(function* (
  accountId: string,
  ctx: SyncContext,
): Effect.fn.Return<void, Error> {
  const regular = (yield* Effect.forEach(REGULAR_ID_PREFIXES, (prefix) =>
    store.getMessageIdsWithPrefix(accountId, prefix),
  )).flat();
  if (regular.length === 0 || hasPendingLabelWrites(accountId)) return;
  const repair = yield* Effect.result(
    Effect.gen(function* () {
      const immutable = yield* toImmutableIds(accountId, regular);
      const { gone } = yield* findApiMessages(
        accountId,
        regular.filter((id) => !immutable.has(id)),
      );
      const fresh = yield* getApiMessages(
        accountId,
        [...new Set(immutable.values())],
        SUMMARY_FIELDS,
        true,
      );
      return { immutable, gone, fresh };
    }),
  );
  if (Result.isFailure(repair)) {
    const err = repair.failure;
    if (err instanceof SyncCancelled) return yield* Effect.fail(err);
    logger.warn("outlook-sync", `couldn't repair regular ids of ${accountId}; trying next sync`, {
      error: (err as Error).message,
    });
    return;
  }
  yield* undisturbed(
    Effect.gen(function* () {
      yield* evaluate(ctx.assertActive);
      const { immutable, gone, fresh } = repair.success;
      const replaced = new Set(fresh.map((m) => m.id));
      const dropped = [
        ...(yield* Effect.filter(
          regular,
          Effect.fnUntraced(function* (id: string) {
            const target = immutable.get(id);
            return !!(
              target &&
              (replaced.has(target) || (yield* store.getMessageLabelIds(accountId, target)))
            );
          }),
        )),
        ...gone,
      ];
      const touched = new Set(
        (yield* Effect.forEach(dropped, (id) => store.getMessageLabelIds(accountId, id))).flatMap(
          (labels) => labels ?? [],
        ),
      );
      yield* store.applyHistoryChanges(
        accountId,
        dropped.map((id) => ({ kind: "deleted" as const, id })),
      );
      const summaries = fresh.map((m) => toSummary(accountId, m));
      yield* store.upsertMessages(accountId, summaries);
      for (const m of summaries) for (const l of m.labelIds) touched.add(l);
      yield* store.recountLabels(accountId, [...touched]);
      yield* evaluate(() => ctx.bumpRevision());
    }),
  );
});

const dropSkippedFolderMail = Effect.fnUntraced(function* (accountId: string, ctx: SyncContext) {
  yield* evaluate(ctx.assertActive);
  const ids = (yield* Effect.forEach(skippedFolderIds(accountId), (folderId) =>
    store.getMessageIdsForLabel(accountId, `${FOLDER_PREFIX}${folderId}`),
  )).flat();
  if (ids.length === 0) return;
  yield* store.applyHistoryChanges(
    accountId,
    ids.map((id) => ({ kind: "deleted" as const, id })),
  );
  yield* evaluate(() => ctx.bumpRevision());
}, undisturbed);

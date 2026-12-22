import { undisturbed } from "@otter/runtime/sql-client";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";

import { supervised } from "@otter/runtime/background";
import { backendCache } from "@otter/runtime/cache";
import { measure } from "@otter/shared/error-reports";
import { asError, evaluate } from "@otter/runtime/effects";
import { broadcast } from "@otter/runtime/events";
import { jobsByKey } from "@otter/runtime/jobs";
import { logger } from "@otter/runtime/logger";
import { CurrentLane } from "@otter/runtime/connections/requests";
import { findProvider, isSignedIn, providerFor, signedOutMessage } from "../providers/index.ts";
import { SyncCancelled, type ErrorKind, type MailProvider } from "../providers/provider.ts";
import {
  closeMailbox,
  closeMailboxes,
  mailboxState,
  type MailboxSession,
} from "@otter/runtime/connections/session";
import { getAttachmentBytes, hasCachedAttachment } from "../storage/attachment-cache.ts";
import { mailAvailable, mailEnabled, updateVisibility } from "../visibility.ts";
import { activeMailboxes, currentActivity, mailActivity, stopMailActivity } from "../activity.ts";
import { suspendImap, suspendImapConnections } from "../providers/imap/connection.ts";
import { forgetLiveCursors } from "./live-paging.ts";
import { isAccountId, listAccounts } from "@otter/runtime/connections/account-store";
import { platform } from "@otter/runtime/platform";
import * as store from "../storage/mail-store.ts";
import { notifyNewMail, updateDockBadge, requestBadgeUpdate } from "./notifier.ts";
import {
  forgetSyncHealth,
  syncFailed,
  syncSucceeded,
  syncTags,
} from "@otter/runtime/connections/sync-health";
import type { MessageDetail, SyncStatus } from "@otter/contracts/mail-model";

const jobs = backendCache(() => ({
  running: jobsByKey<MailboxSession>(),
  backfilling: jobsByKey<MailboxSession, store.SyncStateRow, Error>(),
  downloading: jobsByKey<MailboxSession>(),
  watches: new Map<MailboxSession, () => Effect.Effect<void>>(),
  pushedAccounts: new Set<string>(),
  stopping: false,
}));

type Backoff = { count: number; retryAt: number };
type Progress = {
  status?: SyncStatus;
  lastFinishedAt?: number;
  syncFailure?: Backoff;
  backfillFailure?: Backoff;
  rerun?: "explicit" | "push";
  watched?: boolean;
};

const progress = mailboxState((): Progress => ({}));

function ensureStatus(session: MailboxSession): SyncStatus {
  const state = progress(session);
  if (state.status) return state.status;
  const { accountId } = session;

  state.status = {
    accountId,
    syncing: false,
    phase: "idle",
    synced: 0,
    total: null,
    lastSyncAt: null,
    fullSyncDone: false,
    error: null,
    signInNeeded: false,
    download: null,
    revision: 0,
  };
  return state.status;
}

function update(session: MailboxSession, patch: Partial<SyncStatus>): void {
  session.assertActive();
  Object.assign(ensureStatus(session), patch);
}

function bumpRevision(session: MailboxSession): void {
  session.assertActive();
  ensureStatus(session).revision++;
}

export const forgetMessage = Effect.fnUntraced(function* (accountId: string, messageId: string) {
  if (yield* store.deleteMessage(accountId, messageId)) bumpRevision(mailActivity(accountId));
}, undisturbed);

export const getSyncStatus = Effect.fnUntraced(function* (accountId: string) {
  const session = mailActivity(accountId);
  const status = ensureStatus(session);
  const cached = yield* store.getSyncState(accountId);
  return {
    ...status,
    lastSyncAt: cached.lastSyncAt,
    fullSyncDone: cached.fullSyncDone,
    syncing: jobs().running.has(session) || status.syncing,
    download: status.download ? { ...status.download } : null,
  };
});

// A sync invalidates lists. Their refetch must not trigger another sync immediately.
const READ_TRIGGER_COOLDOWN_MS = 20_000;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 10 * 60_000;
const PUSHED_POLL_MS = 5 * 60_000;

function backoff(previous?: Backoff): Backoff {
  const count = (previous?.count ?? 0) + 1;
  const delay = Math.min(BACKOFF_BASE_MS * 2 ** (count - 1), BACKOFF_MAX_MS);
  return { count, retryAt: Date.now() + delay };
}

export function setPushedAccounts(accountIds: Iterable<string>): void {
  jobs().pushedAccounts = new Set(accountIds);
}

function startWatch(session: MailboxSession): void {
  const { accountId } = session;
  const { watches } = jobs();
  const watch = findProvider(accountId)?.watch;
  if (!watch || watches.has(session)) return;
  const close = watch(accountId, () => {
    if (!session.current() || watches.get(session) !== close) return;
    progress(session).watched = true;
    syncAccount(accountId, { force: true, trigger: "push" });
  });
  watches.set(session, close);
}

function stopWatch(session: MailboxSession) {
  const { watches } = jobs();
  const close = watches.get(session);
  watches.delete(session);
  progress(session).watched = false;
  return close?.() ?? Effect.void;
}

export function followMailboxArrangement(value: string | undefined) {
  const { was, turnedOff } = updateVisibility(value);
  for (const id of turnedOff) if (!was.has(id) && isAccountId(id)) pauseMailbox(id);
  for (const id of was) if (!turnedOff.has(id) && isAccountId(id)) syncAccount(id, { force: true });
  // An alias mailbox turned on or off changes what its parent's tab may leave out (`restScope`).
  const toggled = [...was, ...turnedOff].filter((id) => was.has(id) !== turnedOff.has(id));
  if (toggled.some((id) => !isAccountId(id))) broadcast("gmail:mail-changed");
  requestBadgeUpdate();
}

/** An explicit request bypasses cooldown and failure backoff. A push only bypasses cooldown. */
export function syncAccount(
  accountId: string,
  opts?: { force?: boolean; trigger?: "timer" | "push" },
): void {
  const { stopping, running, pushedAccounts } = jobs();
  if (stopping || !mailEnabled(accountId)) return;
  const session = mailActivity(accountId);
  const state = progress(session);
  const explicit = opts?.force === true && opts.trigger === undefined;
  if (running.has(session)) {
    if (explicit) state.rerun = "explicit";
    else if (opts?.trigger === "push") state.rerun ??= "push";
    return;
  }
  if (!isSignedIn(accountId)) {
    Effect.runFork(stopWatch(session));
    update(session, { syncing: false, error: signedOutMessage(accountId), signInNeeded: true });
    return;
  }
  startWatch(session);
  if (!explicit && Date.now() < (state.syncFailure?.retryAt ?? 0)) return;
  const elapsed = Date.now() - (state.lastFinishedAt ?? 0);
  if (
    opts?.trigger === "timer" &&
    (pushedAccounts.has(accountId) || state.watched) &&
    elapsed < PUSHED_POLL_MS
  )
    return;
  if (!opts?.force && elapsed < READ_TRIGGER_COOLDOWN_MS) return;

  const job = running.start(
    session,
    supervised(
      "Mail.sync",
      runSync(session).pipe(
        Effect.catchIf(
          (error) => error instanceof SyncCancelled,
          () => Effect.void,
        ),
      ),
    ),
  );
  Fiber.runIn(job, session.scope);
  broadcast("gmail:sync-started");
  job.addObserver(() => {
    if (!session.current()) return;
    const again = state.rerun;
    state.rerun = undefined;
    state.lastFinishedAt = Date.now();
    if (again)
      syncAccount(accountId, again === "push" ? { force: true, trigger: "push" } : { force: true });
  });
}

type SyncOptions = {
  force?: boolean;
  trigger?: "timer" | "push";
  wait?: boolean;
};
export const syncAllAccounts = Effect.fnUntraced(function* (opts?: SyncOptions) {
  const active = jobs();
  if (!mailAvailable()) return;
  const result = yield* Effect.result(
    Effect.gen(function* () {
      const accounts = yield* listAccounts();
      if (active.stopping || active !== jobs()) return;
      yield* evaluate(() => {
        for (const account of accounts) syncAccount(account.id, opts);
      });
      if (opts?.wait) yield* active.running.settled;
    }),
  );
  if (Result.isFailure(result) && !active.stopping)
    logger.error("mail-sync", `syncAllAccounts failed: ${String(result.failure)}`, result.failure);
});

export function openMailSync() {
  const active = jobs();
  active.stopping = false;
  return Effect.gen(function* () {
    if (active.stopping) return;
    active.stopping = true;
    yield* Effect.all([closeMailboxes, ...[...active.watches.keys()].map(stopWatch)], {
      concurrency: "unbounded",
      discard: true,
    });
    yield* Effect.all(
      [active.running.settled, active.backfilling.settled, active.downloading.settled],
      {
        discard: true,
      },
    );
    active.pushedAccounts.clear();
    updateVisibility(undefined);
  });
}

const retireMailbox = Effect.fnUntraced(function* (accountId: string) {
  const session = currentActivity(accountId);
  jobs().pushedAccounts.delete(accountId);
  forgetLiveCursors(accountId);
  const closed = stopMailActivity(accountId);
  if (session)
    yield* Effect.all([closed, stopWatch(session)], {
      concurrency: "unbounded",
      discard: true,
    });
});

export function pauseMailbox(accountId: string) {
  Effect.runFork(
    retireMailbox(accountId).pipe(
      Effect.catch((error) =>
        Effect.sync(() => logger.failure("mail-sync", "Couldn't stop mailbox sync", error)),
      ),
    ),
  );
  suspendImap(accountId);
}

export function pauseMail() {
  for (const accountId of activeMailboxes()) pauseMailbox(accountId);
  suspendImapConnections();
  jobs().pushedAccounts.clear();
  requestBadgeUpdate();
}

export const forgetAccount = Effect.fnUntraced(function* (accountId: string) {
  forgetSyncHealth(accountId);
  yield* Effect.all([retireMailbox(accountId), closeMailbox(accountId)], {
    concurrency: "unbounded",
    discard: true,
  });
});

function describeSyncError(accountId: string, err: unknown): string {
  const provider = findProvider(accountId);
  if (provider) return provider.describeError(err);
  const text = String(err);
  return text.length > 240 ? `${text.slice(0, 240)}…` : text;
}

function syncFailureLevel(provider: MailProvider, err: unknown): "warn" | "error" {
  return provider.errorKind(err) ? "warn" : "error";
}

function needsSignIn(accountId: string, provider: MailProvider, err: unknown): boolean {
  return !isSignedIn(accountId) || provider.errorKind(err) === "auth";
}

function laneStatus(
  session: MailboxSession,
  syncRunning = jobs().running.has(session),
): Pick<SyncStatus, "syncing" | "phase"> {
  if (jobs().backfilling.has(session)) return { syncing: true, phase: "full" };
  return syncRunning
    ? { syncing: true, phase: ensureStatus(session).phase }
    : { syncing: false, phase: "idle" };
}

function measured(
  provider: MailProvider,
  lane: "sync" | "backfill",
  full: boolean,
  work: Effect.Effect<void, Error>,
) {
  return Effect.callback<void, Error>((resume, signal) => {
    const done = measure(
      `${provider.kind} ${lane}`,
      "mail.sync",
      () => Effect.runPromise(work.pipe(Effect.provideService(CurrentLane, lane)), { signal }),
      { provider: provider.kind, full },
    ).then(
      () => resume(Effect.void),
      (error) => resume(Effect.fail(asError(error))),
    );
    // Wait for interrupted provider finalizers before releasing mailbox storage.
    return Effect.promise(() => done);
  });
}

const runSync = Effect.fnUntraced(function* (session: MailboxSession) {
  yield* evaluate(session.assertActive);
  const provider = yield* evaluate(() => providerFor(session.accountId));
  const { lastSyncAt, fullSyncDone } = yield* store.getSyncState(session.accountId);
  yield* measured(provider, "sync", !fullSyncDone, runSyncNow(session, provider, lastSyncAt));
});

const runSyncNow = Effect.fnUntraced(function* (
  session: MailboxSession,
  provider: MailProvider,
  lastSyncAt: number | null,
) {
  const { accountId } = session;
  const state = progress(session);
  const startedAt = Date.now();
  const shown = (patch: Partial<SyncStatus>) => {
    if (!jobs().backfilling.has(session)) return patch;
    const { phase: _phase, synced: _synced, total: _total, ...rest } = patch;
    return rest;
  };
  yield* evaluate(() =>
    update(session, shown({ syncing: true, error: null, synced: 0, total: null })),
  );

  const result = yield* Effect.exit(
    Effect.gen(function* () {
      yield* provider.sync(accountId, {
        update: (patch) => update(session, shown(patch)),
        bumpRevision: () => bumpRevision(session),
        assertActive: session.assertActive,
        newMail: (messages) => notifyNewMail(session, messages, lastSyncAt),
      });

      yield* undisturbed(
        Effect.gen(function* () {
          yield* evaluate(session.assertActive);
          yield* store.setSyncState(accountId, { lastSyncAt: startedAt });
          state.syncFailure = undefined;
          syncSucceeded("mail", accountId);

          update(session, {
            ...laneStatus(session, false),
            signInNeeded: false,
            lastSyncAt: startedAt,
            fullSyncDone: (yield* store.getSyncState(accountId)).fullSyncDone,
          });
        }),
      );
    }),
  );
  if (Exit.isFailure(result)) {
    const err = Cause.squash(result.cause);
    if (!session.current() || err instanceof SyncCancelled) return;
    state.syncFailure = backoff(state.syncFailure);
    syncFailed("mail", accountId, err, provider.errorKind(err));
    logger[syncFailureLevel(provider, err)](
      "mail-sync",
      `${provider.kind} sync failed for ${accountId}: ${describeSyncError(accountId, err)}`,
      { error: err, tags: syncTags(accountId) },
    );
    update(session, {
      ...laneStatus(session, false),
      error: describeSyncError(accountId, err),
      signInNeeded: needsSignIn(accountId, provider, err),
    });
    if (!isSignedIn(accountId)) Effect.runFork(stopWatch(session));
  }

  yield* updateDockBadge();
  if (!isSignedIn(accountId)) return;
  if (provider.needsBackfill && (yield* provider.needsBackfill(accountId))) {
    if (Exit.isSuccess(result)) startBackfill(session, provider);
  } else {
    startDownloads(session, provider);
  }
});

// The provider's long work (Gmail: the first sync of the whole mailbox, the
// refresh after its history feed expired), in its own lane and quota tier:
// the sync lane keeps running beside it, so new mail still comes in. Stopped
// work (quit, rate limits, sleep) picks up where it was after the next sync.

function startBackfill(session: MailboxSession, provider: MailProvider): void {
  const { accountId } = session;
  const { backfilling } = jobs();
  const state = progress(session);
  if (!session.current() || backfilling.has(session) || !provider.backfill) return;
  if (Date.now() < (state.backfillFailure?.retryAt ?? 0)) return;
  const backfill = provider.backfill.bind(provider);
  const work = evaluate(session.assertActive).pipe(
    Effect.andThen(() =>
      backfill(accountId, {
        update: (patch) => update(session, patch),
        bumpRevision: () => bumpRevision(session),
        assertActive: session.assertActive,
        newMail: () => Effect.void,
      }),
    ),
    (task) => measured(provider, "backfill", true, task),
    Effect.andThen(
      undisturbed(Effect.andThen(evaluate(session.assertActive), store.getSyncState(accountId))),
    ),
  );
  const job = Fiber.runIn(backfilling.start(session, work), session.scope);
  job.addObserver((exit) => {
    if (!session.current()) return;
    if (Exit.isSuccess(exit)) {
      state.backfillFailure = undefined;
      update(session, {
        ...laneStatus(session),
        error: null,
        fullSyncDone: exit.value.fullSyncDone,
      });
      bumpRevision(session);
      syncAccount(accountId, { force: true });
      return;
    }
    const error = Cause.squash(exit.cause);
    if (error instanceof SyncCancelled) return;
    state.backfillFailure = backoff(state.backfillFailure);
    const reason = describeSyncError(accountId, error);
    logger[syncFailureLevel(provider, error)](
      "mail-sync",
      `${provider.kind} backfill failed for ${accountId}: ${reason}`,
      { error, tags: syncTags(accountId) },
    );
    update(session, {
      ...laneStatus(session),
      error: reason,
      signInNeeded: needsSignIn(accountId, provider, error),
    });
  });
  update(session, { ...laneStatus(session), synced: 0, total: null });
  broadcast("gmail:sync-started");
}

const PREFETCH_MAX_FILE_BYTES = 15 * 1024 * 1024;

/**
 * Cache the attachment bytes of every draft (drafts are few and editing one
 * re-uploads its files, so they must be in memory before the composer can
 * save). Other mail keeps fetching attachments lazily — getAttachmentData
 * write-through means anything opened once is cached from then on.
 */
const prefetchDraftAttachments = Effect.fnUntraced(function* (
  session: MailboxSession,
  provider: MailProvider,
) {
  const { accountId } = session;
  const assertActive = evaluate(session.assertActive);
  const prefetch = Effect.fnUntraced(function* (id: string) {
    let detail = yield* store.getMessageDetail(accountId, id);
    if (!detail) {
      const fetched = yield* provider.getMessage(accountId, id);
      yield* undisturbed(
        Effect.gen(function* () {
          yield* evaluate(session.assertActive);
          yield* store.upsertMessageDetail(accountId, fetched);
        }),
      );
      detail = fetched;
    }
    for (const { id: attachmentId, size } of detail.attachments) {
      if (size > PREFETCH_MAX_FILE_BYTES) continue;
      if (yield* hasCachedAttachment(accountId, id, attachmentId)) continue;
      yield* assertActive;
      yield* getAttachmentBytes(accountId, id, attachmentId);
    }
  });
  yield* assertActive;
  for (const id of yield* store.getMessageIdsForLabel(accountId, "DRAFT")) {
    yield* assertActive;
    yield* prefetch(id).pipe(
      Effect.catch((error) => {
        if (error instanceof SyncCancelled) return Effect.fail(error);
        const reason = describeSyncError(accountId, error);
        logger.info("mail-sync", `draft attachment prefetch skipped ${id}: ${reason}`);
        return Effect.void;
      }),
    );
  }
});

// Full bodies for every message, newest first, so the whole mailbox reads
// offline. Runs as prefetch work (after the user and sync in the quota
// queue), in its own lane: a big backlog takes a while and must not keep the
// account "syncing" or delay new mail. A pass stops when the server pushes
// back (rate limit, offline) and the next sync starts a new one.

const DOWNLOAD_CHUNK = 60;
const DOWNLOAD_CONCURRENCY = 6;

function startDownloads(session: MailboxSession, provider: MailProvider): void {
  const { accountId } = session;
  const { downloading } = jobs();
  if (!session.current() || downloading.has(session)) return;
  const work = evaluate(session.assertActive).pipe(
    Effect.andThen(downloadBodies(session, provider)),
    Effect.andThen(prefetchDraftAttachments(session, provider)),
    Effect.provideService(CurrentLane, "prefetch"),
    Effect.withSpan("Mail.prefetch"),
    Effect.catch((error) =>
      Effect.sync(() => {
        if (session.current() && !(error instanceof SyncCancelled))
          logger.info(
            "mail-sync",
            `offline download paused for ${accountId}: ${describeSyncError(accountId, error)}`,
          );
      }),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        if (session.current()) update(session, { download: null });
      }),
    ),
  );
  Fiber.runIn(downloading.start(session, work), session.scope);
}

type Download = { threadId: string | null; ids: string[] };
type Downloading = {
  session: MailboxSession;
  provider: MailProvider;
  attempted: Set<string>;
  /** Messages whose conversation couldn't be read whole: one by one, then. */
  singly: Set<string>;
};

const PUSHED_BACK = new Set<ErrorKind | null>(["rateLimit", "network", "auth"]);

/** The messages one download brought, or "pushedBack" when the server wants us to wait. */
const downloadOne = Effect.fnUntraced(function* (
  { session, provider, attempted, singly }: Downloading,
  { threadId, ids }: Download,
): Effect.fn.Return<MessageDetail[] | "pushedBack" | "singly", Error> {
  const { accountId } = session;
  const id = ids[0]!;
  const read =
    threadId && provider.getThread
      ? provider.getThread(accountId, threadId)
      : Effect.map(provider.getMessage(accountId, id), (detail) => [detail]);
  for (const each of ids) attempted.add(each);
  const result = yield* Effect.result(read);
  if (Result.isSuccess(result)) return result.success;

  const error = result.failure;
  yield* evaluate(session.assertActive);
  if (error instanceof SyncCancelled) return yield* Effect.fail(error);
  const kind = provider.errorKind(error);
  if (PUSHED_BACK.has(kind) || !isSignedIn(accountId)) {
    for (const each of ids) attempted.delete(each);
    return "pushedBack";
  }
  if (threadId) {
    for (const each of ids) {
      attempted.delete(each);
      singly.add(each);
    }
    return "singly";
  }
  if (kind === "notFound") {
    yield* undisturbed(
      Effect.andThen(evaluate(session.assertActive), forgetMessage(accountId, id)),
    );
  } else {
    logger.info("mail-sync", `body fetch failed for ${id}: ${describeSyncError(accountId, error)}`);
    yield* undisturbed(
      Effect.andThen(evaluate(session.assertActive), store.markBodyFetchFailed(accountId, id)),
    );
  }
  return [];
});

const nextDownloads = Effect.fnUntraced(function* ({
  session,
  provider,
  attempted,
  singly,
}: Downloading) {
  const threads = new Map<string, string[]>();
  for (const m of yield* store.getUndownloadedMessages(session.accountId, DOWNLOAD_CHUNK)) {
    if (attempted.has(m.id)) continue;
    const key = provider.getThread && !singly.has(m.id) ? m.threadId : m.id;
    threads.set(key, [...(threads.get(key) ?? []), m.id]);
  }
  return [...threads].map(([threadId, ids]) => ({
    threadId: ids.length > 1 ? threadId : null,
    ids,
  }));
});

const downloadBodies = Effect.fnUntraced(function* (
  session: MailboxSession,
  provider: MailProvider,
) {
  const { accountId } = session;
  const total = platform().offlineDownloads ? yield* store.countUndownloaded(accountId) : 0;
  if (total === 0) return;
  const downloading = {
    session,
    provider,
    attempted: new Set<string>(),
    singly: new Set<string>(),
  };
  let done = 0;
  yield* evaluate(() => update(session, { download: { done, total } }));
  for (;;) {
    let pushedBack = false;
    yield* evaluate(session.assertActive);
    if (provider.isCoolingDown?.(accountId)) break;
    const batch = yield* nextDownloads(downloading);
    if (batch.length === 0) break;
    const details: MessageDetail[] = [];
    yield* Effect.forEach(
      batch,
      Effect.fnUntraced(function* (download) {
        if (pushedBack || !session.current()) return;
        const read = yield* downloadOne(downloading, download);
        if (read === "singly") return;
        if (read === "pushedBack") pushedBack = true;
        else details.push(...read);
        done += download.ids.length;
        yield* evaluate(() =>
          update(session, { download: { done: Math.min(done, total), total } }),
        );
      }),
      { concurrency: DOWNLOAD_CONCURRENCY, discard: true },
    );
    yield* undisturbed(
      Effect.gen(function* () {
        yield* evaluate(session.assertActive);
        const gone = new Set(
          yield* store.filterUnknownIds(
            accountId,
            details.map((m) => m.id),
          ),
        );
        yield* store.upsertMessageDetails(
          accountId,
          details.filter((m) => !gone.has(m.id)),
        );
      }),
    );
    if (pushedBack) return;
  }
});

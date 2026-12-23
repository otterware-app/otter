import { mailMessage } from "../providers/errors.ts";
import { syncReason } from "@otter/runtime/connections/provider-failure";
import { isSignedOut } from "@otter/contracts/failures";
import { undisturbed } from "@otter/runtime/sql-client";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";

import { supervised } from "@otter/runtime/background";
import { backendState } from "@otter/runtime/scope";
import { measureEffect } from "@otter/shared/error-reports";
import * as Clock from "effect/Clock";
import { evaluate } from "@otter/runtime/effects";
import { broadcast } from "@otter/runtime/events";
import { jobsByKey } from "@otter/runtime/jobs";
import { logger } from "@otter/runtime/logger";
import { CurrentLane, isSyncCancelled } from "@otter/runtime/connections/requests";
import { findProvider, isSignedIn, providerFor, signedOutMessage } from "../providers/index.ts";
import { mailFailure, type MailProvider } from "../providers/provider.ts";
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
import { Device } from "@otter/runtime/services";
import * as store from "../storage/mail-store.ts";
import { notifyNewMail, updateDockBadge, requestBadgeUpdate } from "./notifier.ts";
import {
  forgetSyncHealth,
  syncFailed,
  syncSucceeded,
  syncTags,
} from "@otter/runtime/connections/sync-health";
import type { MessageDetail, SyncStatus } from "@otter/contracts/mail-model";

const jobs = backendState(() => ({
  running: jobsByKey<MailboxSession>(),
  backfilling: jobsByKey<MailboxSession, store.SyncStateRow, Error>(),
  downloading: jobsByKey<MailboxSession>(),
  watches: new Map<MailboxSession, Fiber.Fiber<void>>(),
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
    syncing: (yield* jobs).running.has(session) || status.syncing,
    download: status.download ? { ...status.download } : null,
  };
});

const READ_TRIGGER_COOLDOWN_MS = 20_000;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 10 * 60_000;
const PUSHED_POLL_MS = 5 * 60_000;

function backoff(now: number, previous?: Backoff): Backoff {
  const count = (previous?.count ?? 0) + 1;
  const delay = Math.min(BACKOFF_BASE_MS * 2 ** (count - 1), BACKOFF_MAX_MS);
  return { count, retryAt: now + delay };
}

export function setPushedAccounts(accountIds: Iterable<string>): void {
  jobs.current().pushedAccounts = new Set(accountIds);
}

const startWatch = Effect.fnUntraced(function* (session: MailboxSession) {
  const { accountId } = session;
  const { watches } = yield* jobs;
  const watch = findProvider(accountId)?.watch;
  if (!watch || watches.has(session)) return;
  const onChange: Effect.Effect<void> = Effect.suspend(() => {
    if (!session.current() || watches.get(session) !== job) return Effect.void;
    progress(session).watched = true;
    return Effect.forkIn(
      syncAccount(accountId, { force: true, trigger: "push" }),
      session.scope,
    ).pipe(Effect.asVoid);
  });
  const job = yield* Effect.forkIn(
    Effect.scoped(supervised("Mail.watch", watch(accountId, onChange))),
    session.scope,
  );
  watches.set(session, job);
});

function stopWatch(session: MailboxSession) {
  const { watches } = jobs.current();
  const job = watches.get(session);
  watches.delete(session);
  progress(session).watched = false;
  return job ? Fiber.interrupt(job) : Effect.void;
}

export const followMailboxArrangement = Effect.fnUntraced(function* (value: string | undefined) {
  const { was, turnedOff } = updateVisibility(value);
  for (const id of turnedOff) if (!was.has(id) && isAccountId(id)) yield* pauseMailbox(id);
  for (const id of was)
    if (!turnedOff.has(id) && isAccountId(id)) yield* syncAccount(id, { force: true });
  const toggled = [...was, ...turnedOff].filter((id) => was.has(id) !== turnedOff.has(id));
  if (toggled.some((id) => !isAccountId(id))) broadcast("gmail:mail-changed");
  requestBadgeUpdate();
});

export const syncAccount = Effect.fnUntraced(function* (
  accountId: string,
  opts?: { force?: boolean; trigger?: "timer" | "push" },
): Effect.fn.Return<void> {
  const { stopping, running, pushedAccounts } = yield* jobs;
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
    yield* stopWatch(session);
    update(session, { syncing: false, error: signedOutMessage(accountId), signInNeeded: true });
    return;
  }
  yield* startWatch(session);
  const now = yield* Clock.currentTimeMillis;
  if (!explicit && now < (state.syncFailure?.retryAt ?? 0)) return;
  const elapsed = now - (state.lastFinishedAt ?? 0);
  if (
    opts?.trigger === "timer" &&
    (pushedAccounts.has(accountId) || state.watched) &&
    elapsed < PUSHED_POLL_MS
  )
    return;
  if (!opts?.force && elapsed < READ_TRIGGER_COOLDOWN_MS) return;

  const sync = supervised(
    "Mail.sync",
    runSync(session).pipe(Effect.catchTag("SyncCancelled", () => Effect.void)),
  );
  const work = Effect.gen(function* () {
    for (;;) {
      yield* sync;
      if (!session.current()) return;
      const again = state.rerun;
      state.rerun = undefined;
      state.lastFinishedAt = yield* Clock.currentTimeMillis;
      if (!again || (yield* jobs).stopping || !mailEnabled(accountId)) return;
      if (!isSignedIn(accountId)) {
        yield* stopWatch(session);
        update(session, { syncing: false, error: signedOutMessage(accountId), signInNeeded: true });
        return;
      }
      if (again === "push" && state.lastFinishedAt < (state.syncFailure?.retryAt ?? 0)) return;
      broadcast("gmail:sync-started");
    }
  });
  yield* running.start(session, work, session.scope);
  broadcast("gmail:sync-started");
});

type SyncOptions = {
  force?: boolean;
  trigger?: "timer" | "push";
  wait?: boolean;
};
export const syncAllAccounts = Effect.fnUntraced(function* (opts?: SyncOptions) {
  const active = yield* jobs;
  if (!mailAvailable()) return;
  const result = yield* Effect.result(
    Effect.gen(function* () {
      const accounts = yield* listAccounts();
      if (active.stopping || active !== (yield* jobs)) return;
      for (const account of accounts) yield* syncAccount(account.id, opts);
      if (opts?.wait) yield* active.running.settled;
    }),
  );
  if (Result.isFailure(result) && !active.stopping)
    logger.error("mail-sync", `syncAllAccounts failed: ${String(result.failure)}`, result.failure);
});

export function openMailSync() {
  const active = jobs.current();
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
  (yield* jobs).pushedAccounts.delete(accountId);
  forgetLiveCursors(accountId);
  const closed = stopMailActivity(accountId);
  if (session)
    yield* Effect.all([closed, stopWatch(session)], {
      concurrency: "unbounded",
      discard: true,
    });
});

export const pauseMailbox = Effect.fnUntraced(function* (accountId: string) {
  yield* Effect.all([retireMailbox(accountId), suspendImap(accountId)], {
    concurrency: "unbounded",
    discard: true,
  });
});

export const pauseMail = Effect.gen(function* () {
  yield* Effect.forEach([...activeMailboxes()], pauseMailbox, {
    concurrency: "unbounded",
    discard: true,
  });
  yield* suspendImapConnections;
  (yield* jobs).pushedAccounts.clear();
  requestBadgeUpdate();
});

export const forgetAccount = Effect.fnUntraced(function* (accountId: string) {
  forgetSyncHealth(accountId);
  yield* Effect.all([retireMailbox(accountId), closeMailbox(accountId)], {
    concurrency: "unbounded",
    discard: true,
  });
});

function describeSyncError(accountId: string, err: unknown): string {
  const provider = findProvider(accountId);
  if (provider) return mailMessage(provider.kind, err);
  const text = String(err);
  return text.length > 240 ? `${text.slice(0, 240)}…` : text;
}

function syncFailureLevel(err: unknown): "warn" | "error" {
  return syncReason(err) ? "warn" : "error";
}

function needsSignIn(accountId: string, err: unknown): boolean {
  return !isSignedIn(accountId) || isSignedOut(err);
}

function laneStatus(
  session: MailboxSession,
  syncRunning = jobs.current().running.has(session),
): Pick<SyncStatus, "syncing" | "phase"> {
  if (jobs.current().backfilling.has(session)) return { syncing: true, phase: "full" };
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
  return measureEffect(
    `${provider.kind} ${lane}`,
    "mail.sync",
    work.pipe(Effect.provideService(CurrentLane, lane)),
    { provider: provider.kind, full },
  );
}

const runSync = Effect.fnUntraced(function* (session: MailboxSession) {
  yield* evaluate(session.assertActive);
  const provider = yield* evaluate(() => providerFor(session.accountId));
  const { lastSyncAt, fullSyncDone } = yield* store.getSyncState(session.accountId);
  yield* measured(provider, "sync", !fullSyncDone, runSyncNow(session, provider, lastSyncAt));
}, Effect.mapError(mailFailure));

const runSyncNow = Effect.fnUntraced(function* (
  session: MailboxSession,
  provider: MailProvider,
  lastSyncAt: number | null,
) {
  const { accountId } = session;
  const state = progress(session);
  const startedAt = yield* Clock.currentTimeMillis;
  const shown = (patch: Partial<SyncStatus>) => {
    if (!jobs.current().backfilling.has(session)) return patch;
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
    if (!session.current() || isSyncCancelled(err)) return;
    state.syncFailure = backoff(yield* Clock.currentTimeMillis, state.syncFailure);
    syncFailed("mail", accountId, err, syncReason(err));
    logger[syncFailureLevel(err)](
      "mail-sync",
      `${provider.kind} sync failed for ${accountId}: ${describeSyncError(accountId, err)}`,
      { error: err, tags: syncTags(accountId) },
    );
    update(session, {
      ...laneStatus(session, false),
      error: describeSyncError(accountId, err),
      signInNeeded: needsSignIn(accountId, err),
    });
    if (!isSignedIn(accountId)) yield* stopWatch(session);
  }

  yield* updateDockBadge();
  if (!isSignedIn(accountId)) return;
  if (provider.needsBackfill && (yield* provider.needsBackfill(accountId))) {
    if (Exit.isSuccess(result)) yield* startBackfill(session, provider);
  } else {
    yield* startDownloads(session, provider);
  }
});

const startBackfill = Effect.fnUntraced(function* (
  session: MailboxSession,
  provider: MailProvider,
) {
  const { accountId } = session;
  const { backfilling } = yield* jobs;
  const state = progress(session);
  if (!session.current() || backfilling.has(session) || !provider.backfill) return;
  if ((yield* Clock.currentTimeMillis) < (state.backfillFailure?.retryAt ?? 0)) return;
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
  const job = yield* backfilling.start(session, work, session.scope);
  const finished = Effect.gen(function* () {
    const exit = yield* Fiber.await(job);
    if (!session.current()) return;
    if (Exit.isSuccess(exit)) {
      state.backfillFailure = undefined;
      update(session, {
        ...laneStatus(session),
        error: null,
        fullSyncDone: exit.value.fullSyncDone,
      });
      bumpRevision(session);
      yield* syncAccount(accountId, { force: true });
      return;
    }
    const error = Cause.squash(exit.cause);
    if (isSyncCancelled(error)) return;
    state.backfillFailure = backoff(yield* Clock.currentTimeMillis, state.backfillFailure);
    const reason = describeSyncError(accountId, error);
    logger[syncFailureLevel(error)](
      "mail-sync",
      `${provider.kind} backfill failed for ${accountId}: ${reason}`,
      { error, tags: syncTags(accountId) },
    );
    update(session, {
      ...laneStatus(session),
      error: reason,
      signInNeeded: needsSignIn(accountId, error),
    });
  });
  yield* Effect.forkIn(finished, session.scope);
  update(session, { ...laneStatus(session), synced: 0, total: null });
  broadcast("gmail:sync-started");
});

const PREFETCH_MAX_FILE_BYTES = 15 * 1024 * 1024;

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
        if (isSyncCancelled(error)) return Effect.fail(error);
        const reason = describeSyncError(accountId, error);
        logger.info("mail-sync", `draft attachment prefetch skipped ${id}: ${reason}`);
        return Effect.void;
      }),
    );
  }
});

const DOWNLOAD_CHUNK = 60;
const DOWNLOAD_CONCURRENCY = 6;

const startDownloads = Effect.fnUntraced(function* (
  session: MailboxSession,
  provider: MailProvider,
) {
  const { accountId } = session;
  const { downloading } = yield* jobs;
  if (!session.current() || downloading.has(session)) return;
  const work = evaluate(session.assertActive).pipe(
    Effect.andThen(downloadBodies(session, provider)),
    Effect.andThen(prefetchDraftAttachments(session, provider)),
    Effect.provideService(CurrentLane, "prefetch"),
    Effect.withSpan("Mail.prefetch"),
    Effect.catch((error) =>
      Effect.sync(() => {
        if (session.current() && !isSyncCancelled(error))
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
  yield* downloading.start(session, work, session.scope);
});

type Download = { threadId: string | null; ids: string[] };
type Downloading = {
  session: MailboxSession;
  provider: MailProvider;
  attempted: Set<string>;
  singly: Set<string>;
};

const PUSHED_BACK = new Set<ReturnType<typeof syncReason>>(["rateLimit", "network", "auth"]);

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
  if (isSyncCancelled(error)) return yield* Effect.fail(error);
  const kind = syncReason(error);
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
  const total = (yield* Device).offlineDownloads ? yield* store.countUndownloaded(accountId) : 0;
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
    if (provider.isCoolingDown?.(accountId, yield* Clock.currentTimeMillis)) break;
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

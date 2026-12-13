import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { measure } from "@otter/shared/error-reports";
import { supervised } from "@otter/runtime/background";
import { backendCache } from "@otter/runtime/cache";
import { attempt } from "@otter/runtime/effects";
import { broadcast } from "@otter/runtime/events";
import { jobsByKey } from "@otter/runtime/jobs";
import { logger } from "@otter/runtime/logger";
import { mapPool } from "@otter/runtime/pool";
import { findProvider, isSignedIn, providerFor, signedOutMessage } from "../providers/index.ts";
import { SyncCancelled, type MailProvider } from "../providers/provider.ts";
import {
  closeMailbox,
  closeMailboxes,
  mailboxState,
  type MailboxSession,
} from "@otter/runtime/connections/session";
import { getAttachmentData, hasCachedAttachment } from "../storage/attachment-cache.ts";
import { mailAvailable, mailEnabled, updateVisibility } from "../visibility.ts";
import { activeMailboxes, currentActivity, mailActivity, stopMailActivity } from "../activity.ts";
import { suspendImap, suspendImapConnections } from "../providers/imap/connection.ts";
import { forgetLiveCursors } from "./live-paging.ts";
import { isAccountId, listAccounts } from "@otter/runtime/connections/account-store";
import { platform } from "@otter/runtime/platform";
import * as store from "../storage/mail-store.ts";
import { notifyNewMail, updateDockBadge } from "./notifier.ts";
import {
  forgetSyncHealth,
  syncFailed,
  syncSucceeded,
  syncTags,
} from "@otter/runtime/connections/sync-health";
import type { MessageDetail, SyncStatus } from "@otter/contracts/mail-model";

const jobs = backendCache(() => ({
  running: jobsByKey<MailboxSession>(),
  backfilling: jobsByKey<MailboxSession, void, Error>(),
  downloading: jobsByKey<MailboxSession>(),
  watches: new Map<MailboxSession, () => void | Promise<void>>(),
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
  const cached = store.getSyncState(accountId);
  state.status = {
    accountId,
    syncing: false,
    phase: "idle",
    synced: 0,
    total: null,
    lastSyncAt: cached.lastSyncAt,
    fullSyncDone: cached.fullSyncDone,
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

export function forgetMessage(accountId: string, messageId: string): void {
  if (store.deleteMessage(accountId, messageId)) bumpRevision(mailActivity(accountId));
}

export function getSyncStatus(accountId: string): SyncStatus {
  const session = mailActivity(accountId);
  const status = ensureStatus(session);
  return {
    ...status,
    syncing: jobs().running.has(session) || status.syncing,
    download: status.download ? { ...status.download } : null,
  };
}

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
  return close?.();
}

export function followMailboxArrangement(value: string | undefined) {
  const { was, turnedOff } = updateVisibility(value);
  for (const id of turnedOff) if (!was.has(id) && isAccountId(id)) pauseMailbox(id);
  for (const id of was) if (!turnedOff.has(id) && isAccountId(id)) syncAccount(id, { force: true });
  // An alias mailbox turned on or off changes what its parent's tab may leave out (`restScope`).
  const toggled = [...was, ...turnedOff].filter((id) => was.has(id) !== turnedOff.has(id));
  if (toggled.some((id) => !isAccountId(id))) broadcast("gmail:mail-changed");
  updateDockBadge();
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
    stopWatch(session);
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
      attempt(() => runSync(session)).pipe(
        Effect.catchIf(
          (error) => error instanceof SyncCancelled,
          () => Effect.void,
        ),
      ),
    ),
  );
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

export async function syncAllAccounts(opts?: {
  force?: boolean;
  trigger?: "timer" | "push";
  wait?: boolean;
}): Promise<void> {
  const active = jobs();
  if (!mailAvailable()) return;
  try {
    const accounts = await listAccounts();
    if (active.stopping || active !== jobs()) return;
    for (const account of accounts) syncAccount(account.id, opts);
    if (opts?.wait) await Effect.runPromise(active.running.settled);
  } catch (err) {
    if (!active.stopping) logger.error("mail-sync", `syncAllAccounts failed: ${String(err)}`, err);
  }
}

export function openMailSync() {
  const active = jobs();
  active.stopping = false;
  return async () => {
    if (active.stopping) return;
    active.stopping = true;
    await Promise.all([closeMailboxes(), ...[...active.watches.keys()].map(stopWatch)]);
    // Provider promises may be between await points. Their final cache access must precede host release.
    await Effect.runPromise(
      Effect.all([active.running.settled, active.backfilling.settled, active.downloading.settled], {
        discard: true,
      }),
    );
    active.pushedAccounts.clear();
    updateVisibility(undefined);
  };
}

async function retireMailbox(accountId: string) {
  const session = currentActivity(accountId);
  jobs().pushedAccounts.delete(accountId);
  forgetLiveCursors(accountId);
  const closed = stopMailActivity(accountId);
  await Promise.all([closed, session && stopWatch(session)]);
}

export function pauseMailbox(accountId: string) {
  void retireMailbox(accountId).catch((error: unknown) =>
    logger.failure("mail-sync", "Couldn't stop mailbox sync", error),
  );
  suspendImap(accountId);
}

export function pauseMail() {
  for (const accountId of activeMailboxes()) pauseMailbox(accountId);
  suspendImapConnections();
  jobs().pushedAccounts.clear();
  updateDockBadge();
}

export async function forgetAccount(accountId: string) {
  forgetSyncHealth(accountId);
  await Promise.all([retireMailbox(accountId), closeMailbox(accountId)]);
}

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

function runSync(session: MailboxSession): Promise<void> {
  session.assertActive();
  const { accountId } = session;
  const provider = providerFor(accountId);
  const full = !store.getSyncState(accountId).fullSyncDone;
  return provider.background("sync", () =>
    measure(`${provider.kind} sync`, "mail.sync", () => runSyncNow(session, provider), {
      provider: provider.kind,
      full,
    }),
  );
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

async function runSyncNow(session: MailboxSession, provider: MailProvider): Promise<void> {
  session.assertActive();
  const { accountId } = session;
  const state = progress(session);
  const { lastSyncAt } = store.getSyncState(accountId);
  const startedAt = Date.now();
  const shown = (patch: Partial<SyncStatus>) => {
    if (!jobs().backfilling.has(session)) return patch;
    const { phase: _phase, synced: _synced, total: _total, ...rest } = patch;
    return rest;
  };
  update(session, shown({ syncing: true, error: null, synced: 0, total: null }));

  let synced = false;
  try {
    await provider.sync(accountId, {
      update: (patch) => update(session, shown(patch)),
      bumpRevision: () => bumpRevision(session),
      assertActive: session.assertActive,
      newMail: (messages) => notifyNewMail(session, messages, lastSyncAt),
    });

    session.assertActive();
    store.setSyncState(accountId, { lastSyncAt: startedAt });
    state.syncFailure = undefined;
    syncSucceeded("mail", accountId);
    synced = true;
    update(session, {
      ...laneStatus(session, false),
      signInNeeded: false,
      lastSyncAt: startedAt,
      fullSyncDone: store.getSyncState(accountId).fullSyncDone,
    });
  } catch (err) {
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
    if (!isSignedIn(accountId)) stopWatch(session);
  }

  updateDockBadge();
  if (!isSignedIn(accountId)) return;
  if (provider.needsBackfill?.(accountId)) {
    if (synced) startBackfill(session, provider);
  } else {
    startDownloads(session, provider);
  }
}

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
  const work = attempt(() => {
    session.assertActive();
    return provider.background("backfill", () =>
      measure(
        `${provider.kind} backfill`,
        "mail.sync",
        () =>
          backfill(accountId, {
            update: (patch) => update(session, patch),
            bumpRevision: () => bumpRevision(session),
            assertActive: session.assertActive,
            newMail: async () => {},
          }),
        { provider: provider.kind, full: true },
      ),
    );
  }).pipe(Effect.withSpan("Mail.backfill"));
  const job = backfilling.start(session, work);
  job.addObserver((exit) => {
    if (!session.current()) return;
    if (Exit.isSuccess(exit)) {
      state.backfillFailure = undefined;
      update(session, {
        ...laneStatus(session),
        error: null,
        fullSyncDone: store.getSyncState(accountId).fullSyncDone,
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
async function prefetchDraftAttachments(
  session: MailboxSession,
  provider: MailProvider,
): Promise<void> {
  session.assertActive();
  const { accountId } = session;
  for (const id of store.getMessageIdsForLabel(accountId, "DRAFT")) {
    session.assertActive();
    try {
      let detail = store.getMessageDetail(accountId, id);
      if (!detail) {
        detail = await provider.getMessage(accountId, id);
        session.assertActive();
        store.upsertMessageDetail(accountId, detail);
      }
      for (const att of detail.attachments) {
        if (att.size > PREFETCH_MAX_FILE_BYTES) continue;
        if (await hasCachedAttachment(accountId, id, att.id)) continue;
        session.assertActive();
        await getAttachmentData(accountId, id, att.id);
      }
    } catch (err) {
      if (err instanceof SyncCancelled) throw err;
      logger.info(
        "mail-sync",
        `draft attachment prefetch skipped ${id}: ${describeSyncError(accountId, err)}`,
      );
    }
  }
}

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
  const work = attempt(() => {
    session.assertActive();
    return provider.background("prefetch", () => downloadBodies(session, provider));
  }).pipe(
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
  downloading.start(session, work);
}

async function downloadBodies(session: MailboxSession, provider: MailProvider): Promise<void> {
  session.assertActive();
  const { accountId } = session;
  const total = platform().offlineDownloads ? store.countUndownloaded(accountId) : 0;
  if (total > 0) {
    let done = 0;
    const attempted = new Set<string>();
    const singly = new Set<string>();
    update(session, { download: { done, total } });
    for (;;) {
      session.assertActive();
      if (provider.isCoolingDown?.(accountId)) break;
      const batch = store
        .getUndownloadedMessages(accountId, DOWNLOAD_CHUNK)
        .filter((m) => !attempted.has(m.id));
      if (batch.length === 0) break;
      const threads = new Map<string, string[]>();
      for (const m of batch) {
        const key = provider.getThread && !singly.has(m.id) ? m.threadId : m.id;
        threads.set(key, [...(threads.get(key) ?? []), m.id]);
      }
      const jobs: { threadId: string | null; ids: string[] }[] = [...threads].map(
        ([threadId, ids]) => ({ threadId: ids.length > 1 ? threadId : null, ids }),
      );
      let pushedBack = false;
      const details: MessageDetail[] = [];
      await mapPool(jobs, DOWNLOAD_CONCURRENCY, async ({ threadId, ids }) => {
        if (pushedBack || !session.current()) return;
        for (const id of ids) attempted.add(id);
        const id = ids[0]!;
        try {
          if (threadId) details.push(...(await provider.getThread!(accountId, threadId)));
          else details.push(await provider.getMessage(accountId, id));
        } catch (err) {
          session.assertActive();
          if (err instanceof SyncCancelled) throw err;
          const kind = provider.errorKind(err);
          if (
            kind === "rateLimit" ||
            kind === "network" ||
            kind === "auth" ||
            !isSignedIn(accountId)
          ) {
            for (const each of ids) attempted.delete(each);
            pushedBack = true;
          } else if (threadId) {
            for (const each of ids) {
              attempted.delete(each);
              singly.add(each);
            }
            return;
          } else if (kind === "notFound") {
            forgetMessage(accountId, id);
          } else {
            logger.info(
              "mail-sync",
              `body fetch failed for ${id}: ${describeSyncError(accountId, err)}`,
            );
            store.markBodyFetchFailed(accountId, id);
          }
        }
        done += ids.length;
        update(session, { download: { done: Math.min(done, total), total } });
      });
      session.assertActive();
      const gone = new Set(
        store.filterUnknownIds(
          accountId,
          details.map((m) => m.id),
        ),
      );
      store.upsertMessageDetails(
        accountId,
        details.filter((m) => !gone.has(m.id)),
      );
      if (pushedBack) break;
    }
  }

  await prefetchDraftAttachments(session, provider);
}

import * as Option from "effect/Option";
import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { evaluate } from "@otter/runtime/effects";
import { logger } from "@otter/runtime/logger";
import {
  ImapError,
  inUidRanges,
  type FetchedMessage,
  type ImapClient,
  type MailboxStatus,
  type SelectedMailbox,
  type UidRange,
} from "../../protocols/index.ts";
import { hasPendingLabelWrites } from "../../storage/pending-label-writes.ts";
import * as store from "../../storage/mail-store.ts";
import type { MailLabel, MessageSummary } from "@otter/contracts/mail-model";
import type { SyncContext } from "../provider.ts";
import { FolderChanged, FolderGone, inFolder, useImapClient } from "./connection.ts";
import {
  FLAG_LABELS,
  labelsFor,
  listFolders,
  messageId,
  parseMessageId,
  type Folder,
  type Folders,
} from "./folders.ts";
import { DELIVERY_HEADERS, deliveryAddressesOf, SUMMARY_QUERY, toSummary } from "./messages.ts";
import { rememberMove } from "./reads.ts";

const PAGE = 200;
/** Without mod-sequences, flags are only compared when STATUS changed, or this often. */
const FLAG_CHECK_MS = 15 * 60_000;

const decodeFolders = S.decodeUnknownSync(S.Record(recordKey, S.Unknown));
const folderStateSchema = S.StructWithRest(
  S.Struct({
    uidValidity: S.Finite,
    uidNext: S.mutableKey(S.Finite),
    modseq: S.mutableKey(
      S.optional(S.String.check(S.isPattern(/^\d+$/))).pipe(
        S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
      ),
    ),
    below: S.mutableKey(S.Finite),
    label: S.mutableKey(
      S.optional(S.NullOr(S.String)).pipe(
        S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
      ),
    ),
    messages: S.optional(S.NullOr(S.Finite)).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
    unseen: S.optional(S.NullOr(S.Finite)).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
    checkedAt: S.optional(S.Finite).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
  }),
  [S.Record(recordKey, S.Unknown)],
);
const decodeFolderStateSchema = S.decodeUnknownResult(folderStateSchema);

type FolderState = typeof folderStateSchema.Type;

type SyncState = Record<string, FolderState>;

const stateKey = (accountId: string) => `imapSync:${accountId}`;
const deliveredToKey = (accountId: string) => `imapDeliveredTo:${accountId}`;

function readState(accountId: string): SyncState {
  try {
    const raw: unknown = JSON.parse(store.getKv(stateKey(accountId)) ?? "{}");
    const folders = decodeFolders(raw);
    return Object.fromEntries(
      Object.entries(folders).flatMap(([path, value]) => {
        const state = decodeFolderStateSchema(value);
        return state._tag === "Success" ? [[path, state.success] as const] : [];
      }),
    );
  } catch {
    return {};
  }
}

const writeState = (accountId: string, state: SyncState) =>
  store.setKv(stateKey(accountId), JSON.stringify(state));

export const syncImap = Effect.fnUntraced(function* (
  accountId: string,
  ctx: SyncContext,
): Effect.fn.Return<void, Error> {
  ctx.update({ phase: "labels" });
  const { folders, statuses } = yield* readFolders(accountId);
  yield* evaluate(ctx.assertActive);
  if (writeLabels(accountId, labelsOf(accountId, folders, statuses))) ctx.bumpRevision();

  const state = readState(accountId);
  for (const [path, folderState] of Object.entries(state)) {
    if (folders.get(path)) continue;
    dropFolder(accountId, path, folderState.uidValidity);
    delete state[path];
    ctx.bumpRevision();
  }
  writeState(accountId, state);

  const first = !store.getSyncState(accountId).fullSyncDone;
  // Every summary of a mailbox new to the cache comes with its delivery headers.
  if (first && store.countAllMessages(accountId) === 0) {
    store.setKv(deliveredToKey(accountId), "1");
  }
  const total = [...statuses.values()].reduce((sum, s) => sum + (s.messages ?? 0), 0);
  ctx.update(
    first
      ? { phase: "full", synced: store.countAllMessages(accountId), total }
      : { phase: "incremental", synced: 0 },
  );

  const newMail: MessageSummary[] = [];
  for (const folder of folders.synced) {
    yield* evaluate(ctx.assertActive);
    if (relabelFolder(accountId, folder, state[folder.path])) ctx.bumpRevision();
    const run = new FolderSync(accountId, folder, ctx, state[folder.path]);
    const added = yield* run
      .sync(statuses.get(folder.path))
      .pipe(Effect.catchTag("FolderGone", () => Effect.succeed(null)));
    if (!added) continue;
    yield* evaluate(ctx.assertActive);
    state[folder.path] = run.state!;
    writeState(accountId, state);
    if (folder.role === "INBOX") for (const message of added) newMail.push(message);
  }

  yield* evaluate(ctx.assertActive);
  store.recountLabels(accountId, [
    ...folders.synced.flatMap((f) => (f.labelId && allCached(state[f.path]) ? [f.labelId] : [])),
    "STARRED",
    "UNREAD",
  ]);
  if (first) store.setSyncState(accountId, { fullSyncDone: true });
  yield* ctx.newMail(newMail);
});

export const needsDeliveredTo = (accountId: string): boolean =>
  store.getKv(deliveredToKey(accountId)) !== "1";

/** For mail cached before summaries fetched DELIVERY_HEADERS; in the backfill lane, behind sync. */
export const backfillDeliveredTo = Effect.fnUntraced(function* (
  accountId: string,
  ctx: SyncContext,
): Effect.fn.Return<void, Error> {
  for (const [path, folderState] of Object.entries(readState(accountId))) {
    const cached = cachedUids(accountId, folderState.uidValidity, path);
    const uids = [...cached.keys()];
    for (let start = 0; start < uids.length; start += PAGE) {
      const fetched = yield* inFolder(
        accountId,
        path,
        (client) => client.fetch(uids.slice(start, start + PAGE), { headers: DELIVERY_HEADERS }),
        folderState.uidValidity,
      ).pipe(
        Effect.catchTag(["FolderGone", "FolderChanged"], () => Effect.succeed(null)),
        Effect.catchTag("ImapError", (err) =>
          err.status === "NO" || err.status === "BAD" ? Effect.succeed(null) : Effect.fail(err),
        ),
      );
      if (!fetched) break;
      yield* evaluate(ctx.assertActive);
      store.setDeliveredTo(
        accountId,
        fetched.flatMap((message) => {
          const id = cached.get(message.uid);
          return id ? [{ id, deliveredTo: deliveryAddressesOf(message.headers) }] : [];
        }),
      );
    }
  }
  yield* evaluate(ctx.assertActive);
  store.setKv(deliveredToKey(accountId), "1");
  ctx.bumpRevision();
  logger.info("imap-sync", "read the delivery headers of the mail cached before");
});

const allCached = (state: FolderState | undefined) => state?.below === 0;

/**
 * A folder that's all cached counts its cache, as its list does: STATUS also counts mail marked
 * \Deleted, which sync leaves out, and would hold a badge over a list with nothing unread.
 */
function labelsOf(
  accountId: string,
  folders: Folders,
  statuses: Map<string, MailboxStatus>,
): MailLabel[] {
  const state = readState(accountId);
  const labels: MailLabel[] = [];
  for (const folder of folders.synced) {
    if (!folder.labelId) continue;
    const status = statuses.get(folder.path);
    const cached = allCached(state[folder.path]);
    labels.push({
      id: folder.labelId,
      name: folder.role ? folder.labelId : folder.name,
      type: folder.role ? "system" : "user",
      unread: cached
        ? store.countUnreadForLabel(accountId, folder.labelId)
        : (status?.unseen ?? undefined),
      total: cached
        ? store.countMessagesForLabel(accountId, folder.labelId)
        : (status?.messages ?? undefined),
    });
  }
  labels.push({ id: "STARRED", name: "STARRED", type: "system" });
  labels.push({ id: "UNREAD", name: "UNREAD", type: "system" });
  return labels;
}

function writeLabels(accountId: string, labels: MailLabel[]): boolean {
  const before = store.getLabels(accountId);
  store.upsertLabels(accountId, labels);
  store.recountLabels(accountId, ["STARRED", "UNREAD"]);
  const key = (list: MailLabel[]) =>
    JSON.stringify(
      list
        .map((l) => [l.id, l.name, l.unread, l.total])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
  return key(before) !== key(store.getLabels(accountId));
}

const readFolders = (accountId: string) =>
  useImapClient(accountId, (client) =>
    Effect.gen(function* () {
      if (client.mailbox) yield* client.noop();
      const folders = yield* listFolders(accountId, client);
      const statuses = new Map<string, MailboxStatus>();
      for (const { path } of folders.synced) {
        const status = yield* client.status(path).pipe(Effect.orElseSucceed(() => null));
        if (status) statuses.set(path, status);
      }
      return { folders, statuses };
    }),
  );

export const readLabels = (accountId: string) =>
  Effect.map(readFolders(accountId), ({ folders, statuses }) =>
    labelsOf(accountId, folders, statuses),
  );

const isDeleted = (message: FetchedMessage) =>
  message.flags?.some((flag) => flag.toLowerCase() === "\\deleted") ?? false;

type CachedUids = Map<number, string>;

function cachedUids(accountId: string, uidValidity: number, path: string): CachedUids {
  const uids: CachedUids = new Map();
  for (const id of store.getMessageIdsWithPrefix(accountId, `${uidValidity}:`)) {
    const ref = parseMessageId(id);
    if (ref.path === path) uids.set(ref.uid, id);
  }
  return uids;
}

function dropFolder(accountId: string, path: string, uidValidity: number): void {
  const ids = [...cachedUids(accountId, uidValidity, path).values()];
  store.applyHistoryChanges(
    accountId,
    ids.map((id) => ({ kind: "deleted", id })),
  );
  if (ids.length > 0) logger.info("imap-sync", `dropped ${ids.length} cached messages of ${path}`);
}

/**
 * A folder whose label changed (the Archive, which had none before ARCHIVE)
 * moves its cached mail to the new label; answers whether it did.
 */
function relabelFolder(accountId: string, folder: Folder, state: FolderState | undefined): boolean {
  if (!state) return false;
  // Synced before folders kept their label: only the Archive's has changed since.
  const had =
    state.label !== undefined ? state.label : folder.role === "ARCHIVE" ? null : folder.labelId;
  state.label = folder.labelId;
  if (had === folder.labelId) return false;
  const ids = [...cachedUids(accountId, state.uidValidity, folder.path).values()];
  store.applyHistoryChanges(
    accountId,
    ids.flatMap((id) => [
      ...(had ? [{ kind: "labelsRemoved" as const, id, labelIds: [had] }] : []),
      ...(folder.labelId ? [{ kind: "labelsAdded" as const, id, labelIds: [folder.labelId] }] : []),
    ]),
  );
  return true;
}

/**
 * A folder renamed here: its cached mail and sync state follow when the
 * server kept its UIDVALIDITY; otherwise the next sync fetches it anew.
 */
export function renameFolderState(
  accountId: string,
  from: string,
  to: string,
  uidValidity: number,
): void {
  const state = readState(accountId);
  const folderState = state[from];
  if (!folderState) return;
  delete state[from];
  if (folderState.uidValidity === uidValidity) {
    for (const [uid, id] of cachedUids(accountId, uidValidity, from)) {
      const labels = store.getMessageLabelIds(accountId, id) ?? [];
      const nextId = messageId(uidValidity, uid, to);
      store.renameMessage(
        accountId,
        id,
        nextId,
        labels.map((l) => (l === from ? to : l)),
      );
      rememberMove(accountId, id, nextId);
    }
    if (folderState.label === from) folderState.label = to;
    state[to] = folderState;
  } else {
    dropFolder(accountId, from, folderState.uidValidity);
  }
  writeState(accountId, state);
}

class FolderSync {
  constructor(
    private readonly accountId: string,
    private readonly folder: Folder,
    private readonly ctx: SyncContext,
    public state: FolderState | undefined,
  ) {}

  readonly sync = Effect.fnUntraced(
    { self: this },
    function* (
      status: MailboxStatus | undefined,
    ): Effect.fn.Return<MessageSummary[], Error | FolderGone | FolderChanged | ImapError> {
      const prev = this.state;
      if (prev && prev.below === 0 && status && this.unchanged(prev, status)) return [];

      const { path } = this.folder;
      const complete = prev?.below === 0;
      const qresync =
        complete && prev.modseq
          ? { uidValidity: prev.uidValidity, modseq: BigInt(prev.modseq) }
          : undefined;
      const opened = yield* useImapClient(
        this.accountId,
        Effect.fnUntraced(function* (client) {
          const mailbox = yield* client
            .select(path, { qresync })
            .pipe(
              Effect.catchTag("ImapError", (err) =>
                Effect.fail(err.status === "NO" ? new FolderGone({ path }) : err),
              ),
            );
          return {
            mailbox,
            qresynced:
              !!qresync &&
              client.enabled.has("QRESYNC") &&
              mailbox.uidValidity === qresync.uidValidity,
          };
        }),
      );
      const { mailbox } = opened;
      const seen = { messages: status?.messages, unseen: status?.unseen, checkedAt: Date.now() };

      if (prev && prev.uidValidity !== mailbox.uidValidity) {
        logger.info("imap-sync", `${path} has a new UIDVALIDITY; syncing it again`);
        yield* evaluate(this.ctx.assertActive);
        dropFolder(this.accountId, path, prev.uidValidity);
        this.ctx.bumpRevision();
        this.state = undefined;
      }

      if (!this.state || this.state.below > 0) {
        this.state ??= {
          uidValidity: mailbox.uidValidity,
          uidNext: mailbox.uidNext ?? 1,
          modseq: mailbox.highestModseq?.toString(),
          below: mailbox.uidNext ?? Number.MAX_SAFE_INTEGER,
          label: this.folder.labelId,
        };
        yield* this.firstSync();
        Object.assign(this.state, seen);
        return [];
      }

      const added = yield* this.catchUp(this.state, mailbox, opened.qresynced);
      Object.assign(this.state, seen);
      return added;
    },
  );

  private unchanged(prev: FolderState, status: MailboxStatus): boolean {
    if (status.uidValidity !== prev.uidValidity || status.uidNext !== prev.uidNext) return false;
    if (status.messages !== prev.messages) return false;
    if (status.highestModseq !== null) return prev.modseq === String(status.highestModseq);
    return status.unseen === prev.unseen && Date.now() - (prev.checkedAt ?? 0) < FLAG_CHECK_MS;
  }

  private run<T>(fn: (client: ImapClient, mailbox: SelectedMailbox) => Effect.Effect<T, Error>) {
    return evaluate(this.ctx.assertActive).pipe(
      Effect.andThen(() => inFolder(this.accountId, this.folder.path, fn, this.state!.uidValidity)),
    );
  }

  private readonly fetchAndStore = Effect.fnUntraced(
    { self: this },
    function* (
      uids: number[],
    ): Effect.fn.Return<MessageSummary[], Error | FolderGone | FolderChanged | ImapError> {
      const stored: MessageSummary[] = [];
      for (let end = uids.length; end > 0; end -= PAGE) {
        for (const summary of yield* this.fetchPage(uids.slice(Math.max(0, end - PAGE), end))) {
          stored.push(summary);
        }
      }
      return stored;
    },
  );

  private readonly fetchPage = Effect.fnUntraced(
    { self: this },
    function* (
      uids: number[],
    ): Effect.fn.Return<MessageSummary[], Error | FolderGone | FolderChanged | ImapError> {
      const fetched = yield* this.run((client) => client.fetch(uids, SUMMARY_QUERY));
      const summaries: MessageSummary[] = [];
      for (const message of fetched) {
        if (isDeleted(message)) continue;
        summaries.push(yield* toSummary(this.folder, this.state!.uidValidity, message));
      }
      yield* evaluate(this.ctx.assertActive);
      store.upsertMessages(this.accountId, summaries);
      this.ctx.bumpRevision();
      return summaries;
    },
  );

  private readonly firstSync = Effect.fnUntraced({ self: this }, function* (): Effect.fn.Return<
    void,
    Error | FolderGone | FolderChanged | ImapError
  > {
    const state = this.state!;
    const top = state.below === Number.MAX_SAFE_INTEGER ? "*" : String(state.below - 1);
    const uids =
      state.below > 1
        ? (yield* this.run((client) =>
            client.search({ uids: `1:${top}`, deleted: false, gmailRaw: this.folder.gmailRaw }),
          )).filter((uid) => uid < state.below)
        : [];
    const synced = { count: store.countAllMessages(this.accountId) };
    for (let end = uids.length; end > 0; end -= PAGE) {
      const page = uids.slice(Math.max(0, end - PAGE), end);
      synced.count += (yield* this.fetchPage(page)).length;
      this.ctx.update({ synced: synced.count });
      state.below = page[0]!;
      yield* evaluate(() => this.saveCursor());
    }
    state.below = 0;
  });

  private saveCursor(): void {
    this.ctx.assertActive();
    const all = readState(this.accountId);
    all[this.folder.path] = this.state!;
    writeState(this.accountId, all);
  }

  private readonly readFlags = Effect.fnUntraced(
    { self: this },
    function* (
      state: FolderState,
      mailbox: SelectedMailbox,
      qresynced: boolean,
    ): Effect.fn.Return<
      { messages: FetchedMessage[]; allUids?: number[]; skipped?: boolean },
      Error | FolderGone | FolderChanged | ImapError
    > {
      if (qresynced) return { messages: mailbox.changed };
      if (state.modseq !== undefined && mailbox.highestModseq !== null) {
        const changedSince = BigInt(state.modseq);
        if (mailbox.highestModseq === changedSince) return { messages: [] };
        return {
          messages: yield* this.run((client) =>
            client.fetch("1:*", { flags: true }, { changedSince }),
          ),
        };
      }
      if (hasPendingLabelWrites(this.accountId)) return { messages: [], skipped: true };
      const messages = yield* this.run((client) => client.fetch("1:*", { flags: true }));
      if (this.folder.gmailRaw) return { messages };
      return { messages, allUids: messages.filter((m) => !isDeleted(m)).map((m) => m.uid) };
    },
  );

  private flagOps(id: string, flags: string[]): store.HistoryOp[] {
    const want = labelsFor(this.folder, flags).filter((l) => FLAG_LABELS.includes(l));
    const have = store.getMessageLabelIds(this.accountId, id) ?? [];
    const add = want.filter((l) => !have.includes(l));
    const remove = FLAG_LABELS.filter((l) => have.includes(l) && !want.includes(l));
    const ops: store.HistoryOp[] = [];
    if (add.length) ops.push({ kind: "labelsAdded", id, labelIds: add });
    if (remove.length) ops.push({ kind: "labelsRemoved", id, labelIds: remove });
    return ops;
  }

  private changesToKnown(
    known: CachedUids,
    changed: FetchedMessage[],
    vanishedRanges: UidRange[],
  ): store.HistoryOp[] {
    const ops: store.HistoryOp[] = [];
    const drop = (uid: number, id: string) => {
      ops.push({ kind: "deleted", id });
      known.delete(uid);
    };
    for (const message of changed) {
      const id = known.get(message.uid);
      if (!id) continue;
      if (isDeleted(message)) drop(message.uid, id);
      else ops.push(...this.flagOps(id, message.flags ?? []));
    }
    if (vanishedRanges.length === 0) return ops;
    const vanished = inUidRanges(vanishedRanges);
    for (const [uid, id] of known) if (vanished(uid)) drop(uid, id);
    return ops;
  }

  private readonly arrivedSince = Effect.fnUntraced(
    { self: this },
    function* (
      uidNext: number,
      mailbox: SelectedMailbox,
    ): Effect.fn.Return<number[], Error | FolderGone | FolderChanged | ImapError> {
      if (mailbox.uidNext !== null && mailbox.uidNext <= uidNext) return [];
      const uids = yield* this.run((client) =>
        client.search({ uids: `${uidNext}:*`, gmailRaw: this.folder.gmailRaw }),
      );
      return uids.filter((uid) => uid >= uidNext);
    },
  );

  private readonly compareWithServer = Effect.fnUntraced(
    { self: this },
    function* (
      known: CachedUids,
      arrived: number[],
      { allUids, mayMissRestored }: { allUids?: number[]; mayMissRestored: boolean },
    ): Effect.fn.Return<
      { gone: string[]; missing: number[] },
      Error | FolderGone | FolderChanged | ImapError
    > {
      if (!allUids && !mayMissRestored) {
        const { exists, hidesDeleted } = yield* this.run((client, box) =>
          client.search({ deleted: true }).pipe(
            Effect.map((deleted) => ({
              exists: box.exists,
              hidesDeleted: deleted.length > 0,
            })),
          ),
        );
        if (!hidesDeleted && known.size + arrived.length === exists)
          return { gone: [], missing: [] };
      }
      const onServer = new Set(
        allUids ??
          (yield* this.run((client) =>
            client.search({ deleted: false, gmailRaw: this.folder.gmailRaw }),
          )),
      );
      const expected = new Set([...known.keys(), ...arrived]);
      return {
        gone: [...known].filter(([uid]) => !onServer.has(uid)).map(([, id]) => id),
        missing: [...onServer].filter((uid) => !expected.has(uid)),
      };
    },
  );

  private readonly catchUp = Effect.fnUntraced(
    { self: this },
    function* (
      state: FolderState,
      mailbox: SelectedMailbox,
      qresynced: boolean,
    ): Effect.fn.Return<MessageSummary[], Error | FolderGone | FolderChanged | ImapError> {
      const { accountId, folder } = this;
      const flags = yield* this.readFlags(state, mailbox, qresynced);
      const { messages, allUids } = flags;
      const known = cachedUids(accountId, state.uidValidity, folder.path);
      const changed = messages.filter((message) => message.uid < state.uidNext);
      const ops = this.changesToKnown(known, changed, mailbox.vanished);
      const mayMissRestored =
        flags.skipped || changed.some((message) => !isDeleted(message) && !known.has(message.uid));
      const arrived = yield* this.arrivedSince(state.uidNext, mailbox);
      const { gone, missing } = yield* this.compareWithServer(known, arrived, {
        allUids,
        mayMissRestored,
      });
      for (const id of gone) ops.push({ kind: "deleted", id });

      yield* evaluate(this.ctx.assertActive);
      if (ops.length > 0) {
        store.applyHistoryChanges(accountId, ops);
        this.ctx.bumpRevision();
      }
      if (missing.length > 0) {
        logger.info(
          "imap-sync",
          `${folder.path}: fetching ${missing.length} messages the cache missed`,
        );
        yield* this.fetchAndStore(missing);
      }
      const added = yield* this.fetchAndStore(arrived);
      yield* evaluate(this.ctx.assertActive);
      if (added.length > 0) {
        store.recountLabels(accountId, [...new Set(added.flatMap((m) => m.labelIds))]);
      }

      state.uidNext = Math.max(mailbox.uidNext ?? 0, state.uidNext, (arrived.at(-1) ?? 0) + 1);
      if (mailbox.highestModseq !== null) state.modseq = mailbox.highestModseq.toString();
      return added;
    },
  );
}

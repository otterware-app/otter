import { undisturbed } from "@otter/runtime/sql-client";
/**
 * Changing mail on the server. Read and starred are flags (\Seen,
 * \Flagged); every other label is a folder, so applying one moves the
 * message there (one folder per message: `capabilities.multipleLabels` is
 * false). The cache already shows the change (the handlers mirror it first);
 * here the server catches up, and moved messages get their new ids.
 *
 * Conversations follow Gmail's rules as far as folders allow: archiving
 * takes what's in the Inbox (your replies stay in Sent), moving to a folder
 * takes the received mail, trashing takes everything.
 */

import * as Effect from "effect/Effect";
import { inThreadChange } from "@otter/contracts";

import { captureMailbox } from "@otter/runtime/connections/account-store";
import { evaluate } from "@otter/runtime/effects";
import * as store from "../../storage/mail-store.ts";
import type { ImapClient } from "../../protocols/index.ts";
import type { MailLabel } from "@otter/contracts/mail-model";
import type { LabelChange, LabelEdit } from "../provider.ts";
import { findByMessageId, selectFolder, useImapClient } from "./connection.ts";
import {
  byFolder,
  ensureFolder,
  FLAG_LABELS,
  foldersOf,
  isSystemLabel,
  listFolders,
  messageId,
  parseMessageId,
  type Folder,
  type Folders,
  type MessageRef,
} from "./folders.ts";
import { editTrashedFrom, forgetTrashedFrom, planMoves, type Row } from "./move-plan.ts";
import { currentId, getSummaries, rememberMove } from "./reads.ts";
import { renameFolderState } from "./sync.ts";

const rowOf = Effect.fnUntraced(function* (accountId: string, id: string) {
  const current = currentId(accountId, id);
  return { id: current, labelIds: (yield* store.getMessageLabelIds(accountId, current)) ?? [] };
});

const threadRows = Effect.fnUntraced(function* (
  accountId: string,
  threadId: string,
  change: LabelChange,
  from: string | undefined,
) {
  return (yield* store.getThreadMessages(accountId, threadId)).filter((r) =>
    inThreadChange(r.labelIds, change.addLabelIds ?? [], change.removeLabelIds ?? [], from),
  );
});

/** Removes \Deleted messages: only `uids` (UID EXPUNGE); without UIDPLUS, only when nothing else is marked. */
export const expungeOnly = Effect.fnUntraced(function* (client: ImapClient, uids: number[]) {
  if (uids.length === 0) return;
  if (client.has("UIDPLUS")) return yield* client.expunge(uids);
  const marked = yield* client.search({ deleted: true });
  // Someone else's \Deleted mail would go too: ours stays marked (sync hides it) until theirs goes.
  if (marked.every((uid) => uids.includes(uid))) yield* client.expunge();
});

/** The folder's messages still under the ids they had, once it's selected; none when it's gone. */
const selectLive = (client: ImapClient, path: string, refs: MessageRef[]) =>
  selectFolder(client, path).pipe(
    Effect.map((mailbox) => refs.filter((r) => r.uidValidity === mailbox.uidValidity)),
    Effect.catchTag("FolderGone", () => Effect.succeed<MessageRef[]>([])),
  );

/**
 * UID MOVE, or COPY + \Deleted + a careful expunge. Out of Gmail's All Mail,
 * only a copy: there, the message is everywhere it has a label, and taking it
 * out of All Mail would delete it.
 */
const moveUids = Effect.fnUntraced(function* (
  client: ImapClient,
  uids: number[],
  destination: string,
  allMail = false,
) {
  if (!allMail && client.has("MOVE")) return yield* client.move(uids, destination);
  const copied = yield* client.copy(uids, destination);
  if (allMail) return copied;
  yield* client.store(uids, { add: ["\\Deleted"] });
  yield* expungeOnly(client, uids);
  return copied;
});

/**
 * Moves messages to their destinations (id → folder), then re-keys their
 * cached rows. Where the server doesn't say the new UID (no UIDPLUS), it's
 * found by Message-ID; failing that, the row goes and sync brings it back.
 * Answers old id → new id.
 */
const moveMessages = Effect.fnUntraced(function* (
  accountId: string,
  client: ImapClient,
  folders: Folders,
  moves: Map<string, Folder>,
) {
  const owner = captureMailbox(accountId);
  const moved = new Map<string, string>();
  const lost: { from: string; dest: Folder }[] = [];
  const byDest = new Map<Folder, string[]>();
  for (const [id, dest] of moves) {
    if ((yield* evaluate(() => parseMessageId(id))).path === dest.path) continue;
    byDest.set(dest, [...(byDest.get(dest) ?? []), id]);
  }
  for (const [dest, ids] of byDest) {
    for (const [path, refs] of yield* evaluate(() => byFolder(ids))) {
      const live = yield* selectLive(client, path, refs);
      if (live.length === 0) continue;
      const copied = yield* moveUids(
        client,
        live.map((r) => r.uid),
        dest.path,
        folders.isAllMail(path),
      );
      for (const ref of live) {
        const from = messageId(ref.uidValidity, ref.uid, path);
        const uid = copied?.uids.get(ref.uid);
        if (copied && uid !== undefined)
          moved.set(from, messageId(copied.uidValidity, uid, dest.path));
        else lost.push({ from, dest });
      }
    }
  }
  for (const { from, dest } of lost) {
    const header = (yield* store.getStoredReplyHeaders(accountId, from)).messageIdHeader;
    const mailbox = yield* selectFolder(client, dest.path);
    const uids = header ? yield* findByMessageId(client, header) : [];
    if (uids.length > 0) moved.set(from, messageId(mailbox.uidValidity, uids.at(-1)!, dest.path));
    else
      yield* undisturbed(
        Effect.andThen(evaluate(owner.assertActive), store.deleteMessage(accountId, from)),
      );
  }
  yield* undisturbed(
    Effect.gen(function* () {
      yield* evaluate(owner.assertActive);
      for (const [from, to] of moved) {
        const labels = (yield* store.getMessageLabelIds(accountId, from)) ?? [];
        const dest = folders.get((yield* evaluate(() => parseMessageId(to))).path);
        yield* store.renameMessage(accountId, from, to, rowLabels(dest, labels));
        rememberMove(accountId, from, to);
      }
    }),
  );
  return moved;
});

function rowLabels(folder: Folder | undefined, labels: string[]): string[] {
  const flags = labels.filter((l) => FLAG_LABELS.includes(l) && l !== folder?.labelId);
  return folder?.labelId ? [folder.labelId, ...flags] : flags;
}

const settleRows = Effect.fnUntraced(function* (
  accountId: string,
  folders: Folders,
  rows: Row[],
  moved: Map<string, string>,
) {
  for (const row of rows) {
    if (moved.has(row.id)) continue;
    const current = yield* store.getMessageLabelIds(accountId, row.id);
    if (!current) continue;
    const want = rowLabels(
      folders.get((yield* evaluate(() => parseMessageId(row.id))).path),
      current,
    );
    const add = want.filter((l) => !current.includes(l));
    const remove = current.filter((l) => !want.includes(l));
    if (add.length || remove.length) yield* store.applyLabelChange(accountId, row.id, add, remove);
  }
}, undisturbed);

const setFlags = Effect.fnUntraced(function* (
  client: ImapClient,
  ids: string[],
  change: LabelChange,
) {
  const add: string[] = [];
  const remove: string[] = [];
  if (change.addLabelIds?.includes("UNREAD")) remove.push("\\Seen");
  if (change.removeLabelIds?.includes("UNREAD")) add.push("\\Seen");
  if (change.addLabelIds?.includes("STARRED")) add.push("\\Flagged");
  if (change.removeLabelIds?.includes("STARRED")) remove.push("\\Flagged");
  if (add.length === 0 && remove.length === 0) return;
  for (const [path, refs] of yield* evaluate(() => byFolder(ids))) {
    const uids = (yield* selectLive(client, path, refs)).map((r) => r.uid);
    if (uids.length > 0) yield* client.store(uids, { add, remove });
  }
});

const changeLabels = Effect.fnUntraced(function* (
  accountId: string,
  readRows: () => Effect.Effect<Row[], Error>,
  change: LabelChange,
  wholeThread: boolean,
) {
  const owner = captureMailbox(accountId);
  const rows = yield* readRows();
  yield* evaluate(owner.assertActive);
  return yield* useImapClient(accountId, (client) =>
    Effect.gen(function* () {
      const folders = yield* foldersOf(accountId, client);
      const ids = rows.map((r) => r.id);
      yield* setFlags(client, ids, change);
      const moves = yield* planMoves({ accountId, client, folders, rows, change, wholeThread });
      const now = yield* foldersOf(accountId, client);
      const moved = yield* moveMessages(accountId, client, now, moves);
      yield* undisturbed(
        Effect.gen(function* () {
          yield* evaluate(owner.assertActive);
          yield* settleRows(accountId, folders, rows, moved);
          yield* editTrashedFrom(accountId, (origins) => {
            for (const [from, to] of moved) {
              const origin = origins[from] ?? parseMessageId(from).path;
              delete origins[from];
              if (change.addLabelIds?.includes("TRASH")) origins[to] = origin;
            }
          });
        }),
      );
      return moved;
    }),
  );
});

export const modifyMessage = (accountId: string, id: string, change: LabelChange) =>
  changeLabels(
    accountId,
    () => Effect.map(rowOf(accountId, id), (row) => [row]),
    change,
    false,
  ).pipe(Effect.asVoid);

export const modifyThread = (
  accountId: string,
  threadId: string,
  change: LabelChange,
  from?: string,
) =>
  changeLabels(accountId, () => threadRows(accountId, threadId, change, from), change, !from).pipe(
    Effect.asVoid,
  );

export const trashMessage = (accountId: string, id: string) =>
  modifyMessage(accountId, id, { addLabelIds: ["TRASH"] });

export const trashThread = (accountId: string, threadId: string, from?: string) =>
  modifyThread(accountId, threadId, { addLabelIds: ["TRASH"] }, from);

const UNTRASH = { removeLabelIds: ["TRASH"] };
const untrash = (accountId: string, rows: () => Effect.Effect<Row[], Error>) =>
  changeLabels(accountId, rows, UNTRASH, false).pipe(
    Effect.flatMap((moved) => getSummaries(accountId, [...moved.values()])),
  );

export const untrashMessage = (accountId: string, id: string) =>
  untrash(accountId, () => Effect.map(rowOf(accountId, id), (row) => [row]));

export const untrashThread = (accountId: string, threadId: string) =>
  untrash(accountId, () => threadRows(accountId, threadId, UNTRASH, undefined));

export const markRead = (accountId: string, ids: string[]) =>
  changeLabels(
    accountId,
    () => Effect.forEach(ids, (id) => rowOf(accountId, id)),
    { removeLabelIds: ["UNREAD"] },
    false,
  ).pipe(Effect.asVoid);

export const deleteForever = Effect.fnUntraced(function* (accountId: string, ids: string[]) {
  const owner = captureMailbox(accountId);
  yield* useImapClient(accountId, (client) =>
    Effect.gen(function* () {
      const folders = yield* evaluate(() => byFolder(ids.map((id) => currentId(accountId, id))));
      for (const [path, refs] of folders) {
        const uids = (yield* selectLive(client, path, refs)).map((r) => r.uid);
        if (uids.length === 0) continue;
        yield* client.store(uids, { add: ["\\Deleted"] });
        yield* expungeOnly(client, uids);
      }
    }),
  );
  yield* undisturbed(
    Effect.andThen(
      evaluate(owner.assertActive),
      editTrashedFrom(accountId, (origins) => {
        for (const id of ids) delete origins[currentId(accountId, id)];
      }),
    ),
  );
});

export const emptyFolder = Effect.fnUntraced(function* (
  accountId: string,
  labelId: "SPAM" | "TRASH",
  cachedIds: string[],
) {
  const ids = new Set(cachedIds);
  const owner = captureMailbox(accountId);
  yield* useImapClient(accountId, (client) =>
    Effect.gen(function* () {
      const folder = (yield* foldersOf(accountId, client)).forLabel(labelId);
      if (!folder) return;
      const mailbox = yield* selectFolder(client, folder.path);
      const uids = yield* client.search("ALL");
      if (uids.length === 0) return;
      for (const uid of uids) ids.add(messageId(mailbox.uidValidity, uid, folder.path));
      yield* client.store("1:*", { add: ["\\Deleted"] });
      // Everything in the folder goes, so a plain EXPUNGE takes nothing else.
      yield* client.expunge();
    }),
  );
  if (labelId === "TRASH")
    yield* undisturbed(Effect.andThen(evaluate(owner.assertActive), forgetTrashedFrom(accountId)));
  return [...ids];
});

export const createLabel = (accountId: string, name: string) =>
  useImapClient(accountId, (client) =>
    Effect.gen(function* () {
      const path = (yield* listFolders(accountId, client)).pathFor(name);
      yield* client.createMailbox(path);
      const folder = (yield* listFolders(accountId, client)).get(path);
      const label: MailLabel = {
        id: path,
        name: folder?.name ?? name,
        type: "user",
        unread: 0,
        total: 0,
      };
      return label;
    }),
  );

const renameFolder = (accountId: string, labelId: string, name: string) => {
  const owner = captureMailbox(accountId);
  return useImapClient(accountId, (client) =>
    Effect.gen(function* () {
      const folders = yield* listFolders(accountId, client);
      const from = folders.get(labelId);
      if (isSystemLabel(labelId) || from?.role)
        return yield* Effect.fail(new Error("Only your own folders can be renamed."));
      if (!from) return yield* Effect.fail(new Error("That folder isn't on the server any more."));
      const to = folders.pathFor(name);
      if (to === from.path) return;
      yield* client.renameMailbox(from.path, to);
      yield* listFolders(accountId, client);
      const { uidValidity } = yield* client.status(to);
      if (uidValidity !== null)
        yield* undisturbed(
          Effect.andThen(
            evaluate(owner.assertActive),
            renameFolderState(accountId, from.path, to, uidValidity),
          ),
        );
    }),
  );
};

export const updateLabel = (accountId: string, { labelId, name }: LabelEdit) =>
  name ? renameFolder(accountId, labelId, name) : Effect.void;

export const deleteLabel = (accountId: string, labelId: string) =>
  useImapClient(accountId, (client) =>
    Effect.gen(function* () {
      const folder = (yield* listFolders(accountId, client)).get(labelId);
      if (isSystemLabel(labelId) || folder?.role)
        return yield* Effect.fail(new Error("Only your own folders can be deleted."));
      // Deleted or renamed elsewhere since the sidebar listed it: it's gone either way.
      if (!folder) return;
      const mailbox = yield* selectFolder(client, folder.path);
      const uids = yield* client.search("ALL");
      if (uids.length > 0) {
        const archive = yield* ensureFolder(accountId, client, "ARCHIVE", "Archive");
        const moves = new Map(
          uids.map((uid) => [messageId(mailbox.uidValidity, uid, folder.path), archive]),
        );
        yield* moveMessages(accountId, client, yield* foldersOf(accountId, client), moves);
      }
      // Some servers won't delete the folder that's open.
      yield* client.select("INBOX");
      yield* client.deleteMailbox(folder.path);
      yield* listFolders(accountId, client);
    }),
  );

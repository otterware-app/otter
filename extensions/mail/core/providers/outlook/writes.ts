import { mailboxSession, type MailboxSession } from "@otter/runtime/connections/session";
import { evaluate } from "@otter/runtime/effects";
import { undisturbed } from "@otter/runtime/sql-client";
import * as Effect from "effect/Effect";
import { ARCHIVE_LABEL_ID, inThreadChange, SNOOZED_LABEL_ID } from "@otter/contracts";

import { logger } from "@otter/runtime/logger";
import * as store from "../../storage/mail-store.ts";
import { renamePendingLabel } from "../../storage/pending-label-writes.ts";
import type { MailLabel } from "@otter/contracts/mail-model";
import type { LabelChange, LabelEdit } from "../provider.ts";
import * as answers from "./answers.ts";
import type { MasterCategory } from "./answers.ts";
import {
  categoryLabel,
  categoryOf,
  ensureMailbox,
  folderLabel,
  folderOfLabel,
  FOLDER_PREFIX,
  isSyncedFolder,
  labelsFor,
  MASTER_CATEGORIES,
  nearestPreset,
  presetColor,
  readMailbox,
  wellKnownId,
} from "./folders.ts";
import {
  askGraph,
  askGraphAll,
  batchError,
  graphBatch,
  GRAPH_BETA,
  ok,
  tellGraph,
  type BatchRequest,
} from "@otter/runtime/connections/graph";
import { getApiMessages, getSummaries, messagePath, type ApiMessage } from "./messages.ts";

const STATE_FIELDS = "id,parentFolderId,categories,isRead,flag,importance,isDraft,from";

const run = Effect.fnUntraced(function* (accountId: string, requests: BatchRequest[]) {
  for (const answer of yield* graphBatch(accountId, requests)) {
    if (answer && !ok(answer) && answer.status !== 404)
      return yield* Effect.fail(batchError(answer));
  }
});

function isOwnMail(accountId: string, message: ApiMessage): boolean {
  const current = folderLabel(accountId, message.parentFolderId);
  return (
    current === "SENT" ||
    current === "DRAFT" ||
    message.isDraft === true ||
    message.from?.emailAddress?.address?.toLowerCase() === accountId
  );
}

const targetFolder = (labelIds: string[]): string | undefined =>
  ["TRASH", "SPAM"].find((id) => labelIds.includes(id)) ??
  labelIds.find((id) => id.startsWith(FOLDER_PREFIX)) ??
  [ARCHIVE_LABEL_ID, SNOOZED_LABEL_ID, "INBOX"].find((id) => labelIds.includes(id));

function folderAfterLeaving(
  accountId: string,
  message: ApiMessage,
  left: string,
): Effect.Effect<string | null, Error> {
  if (["SPAM", "TRASH", ARCHIVE_LABEL_ID].includes(left)) {
    const received = isOwnMail(accountId, message) ? "sentitems" : "inbox";
    return wellKnownId(accountId, message.isDraft ? "drafts" : received);
  }
  const archivable = left === "INBOX" || left.startsWith(FOLDER_PREFIX);
  return archivable ? wellKnownId(accountId, "archive") : Effect.succeed(null);
}

function destination(
  accountId: string,
  message: ApiMessage,
  change: LabelChange,
  wholeThread: boolean,
): Effect.Effect<string | null, Error> {
  const current = folderLabel(accountId, message.parentFolderId);
  const target = targetFolder(change.addLabelIds ?? []);
  if (target) {
    const ownMailStays = wholeThread && target !== "TRASH" && isOwnMail(accountId, message);
    return target === current || ownMailStays
      ? Effect.succeed(null)
      : folderOfLabel(accountId, target);
  }
  if (!current || !change.removeLabelIds?.includes(current)) return Effect.succeed(null);
  return folderAfterLeaving(accountId, message, current);
}

function editedCategories(
  message: ApiMessage,
  added: Set<string>,
  removed: Set<string>,
): string[] | null {
  const categories = new Set(message.categories ?? []);
  const namesOf = (labelIds: Set<string>) =>
    [...labelIds].map(categoryOf).filter((name) => !!name) as string[];
  const newNames = namesOf(added).filter((name) => !categories.has(name));
  for (const name of newNames) categories.add(name);
  const droppedNames = namesOf(removed).filter((name) => categories.delete(name));
  return newNames.length > 0 || droppedNames.length > 0 ? [...categories] : null;
}

function patchFor(message: ApiMessage, change: LabelChange): Record<string, unknown> | null {
  const added = new Set(change.addLabelIds);
  const removed = new Set(change.removeLabelIds);
  const switched = (labelId: string, isOn: boolean): "on" | "off" | null => {
    if (added.has(labelId) && !isOn) return "on";
    return removed.has(labelId) && isOn ? "off" : null;
  };
  const patch: Record<string, unknown> = {};
  const unread = switched("UNREAD", message.isRead === false);
  if (unread) patch.isRead = unread === "off";
  const starred = switched("STARRED", message.flag?.flagStatus === "flagged");
  if (starred) patch.flag = { flagStatus: starred === "on" ? "flagged" : "notFlagged" };
  const important = switched("IMPORTANT", message.importance === "high");
  if (important) patch.importance = important === "on" ? "high" : "normal";
  const categories = editedCategories(message, added, removed);
  if (categories) patch.categories = categories;
  return Object.keys(patch).length > 0 ? patch : null;
}

/** True: a stranger's message going to Junk; false: one leaving it for the Inbox. */
const junkMove = Effect.fnUntraced(function* (accountId: string, message: ApiMessage, to: string) {
  if (isOwnMail(accountId, message)) return null;
  if (to === (yield* wellKnownId(accountId, "junkemail"))) return true;
  const fromJunk = folderLabel(accountId, message.parentFolderId) === "SPAM";
  if (fromJunk && to === (yield* wellKnownId(accountId, "inbox"))) return false;
  return null;
});

/**
 * Junk and Not junk the way Outlook's own buttons do: the sender joins (or leaves) the
 * mailbox's Blocked senders, so what they send next lands in Junk too, which a move
 * alone doesn't do. Graph has this only in beta (deprecated, with no replacement that
 * blocks), so a refusal falls back to the plain move.
 */
const markJunk = (accountId: string, message: ApiMessage, junk: boolean) => {
  const action = junk ? "markAsJunk" : "markAsNotJunk";
  return tellGraph(accountId, `${GRAPH_BETA}${messagePath(message.id)}/${action}`, {
    method: "POST",
    body: junk ? { moveToJunk: true } : { moveToInbox: true },
  }).pipe(
    Effect.as(true),
    Effect.catch((error) =>
      Effect.sync(() => {
        logger.warn("outlook-writes", `${action} failed for ${accountId}; moving instead`, {
          error: error.message,
        });
        return false;
      }),
    ),
  );
};

const moveTo = (message: ApiMessage, destinationId: string): BatchRequest => ({
  method: "POST",
  url: `${messagePath(message.id)}/move`,
  body: { destinationId },
});

const apply = Effect.fnUntraced(function* (
  accountId: string,
  messages: ApiMessage[],
  change: LabelChange,
  wholeThread: boolean,
) {
  // Properties first: a move answers before Graph has finished with the message.
  const patches: BatchRequest[] = [];
  const moves: BatchRequest[] = [];
  const junkMarks: { message: ApiMessage; junk: boolean }[] = [];
  for (const message of messages) {
    const patch = patchFor(message, change);
    if (patch) patches.push({ method: "PATCH", url: messagePath(message.id), body: patch });
    const to = yield* destination(accountId, message, change, wholeThread);
    const junk = to ? yield* junkMove(accountId, message, to) : null;
    if (junk !== null) junkMarks.push({ message, junk });
    else if (to) moves.push(moveTo(message, to));
  }
  yield* run(accountId, patches);
  yield* Effect.forEach(
    junkMarks,
    Effect.fnUntraced(function* ({ message, junk }) {
      if (yield* markJunk(accountId, message, junk)) return;
      const to = yield* wellKnownId(accountId, junk ? "junkemail" : "inbox");
      moves.push(moveTo(message, to));
    }),
    { concurrency: "unbounded", discard: true },
  );
  yield* run(accountId, moves);
});

function threadMessages(accountId: string, threadId: string) {
  const filter = encodeURIComponent(`conversationId eq '${threadId.replace(/'/g, "''")}'`);
  return askGraphAll(
    answers.message,
    accountId,
    `/me/messages?$filter=${filter}&$select=${STATE_FIELDS}&$top=100`,
  ).pipe(
    Effect.map((messages) => messages.filter((m) => isSyncedFolder(accountId, m.parentFolderId))),
  );
}

export const modifyMessage = (accountId: string, messageId: string, change: LabelChange) =>
  getApiMessages(accountId, [messageId], STATE_FIELDS).pipe(
    Effect.flatMap((messages) => apply(accountId, messages, change, false)),
  );

export const modifyThread = Effect.fnUntraced(function* (
  accountId: string,
  threadId: string,
  change: LabelChange,
  from?: string,
) {
  const add = change.addLabelIds ?? [];
  const remove = change.removeLabelIds ?? [];
  const messages = (yield* threadMessages(accountId, threadId)).filter((m) =>
    inThreadChange(labelsFor(accountId, m), add, remove, from),
  );
  yield* apply(accountId, messages, change, !from);
});

export const trashMessage = (accountId: string, messageId: string) =>
  modifyMessage(accountId, messageId, { addLabelIds: ["TRASH"] });

export const trashThread = (accountId: string, threadId: string, from?: string) =>
  modifyThread(accountId, threadId, { addLabelIds: ["TRASH"] }, from);

const untrash = Effect.fnUntraced(function* (accountId: string, messages: ApiMessage[]) {
  const trashed = messages.filter((m) => folderLabel(accountId, m.parentFolderId) === "TRASH");
  yield* apply(accountId, trashed, { removeLabelIds: ["TRASH"] }, false);
  return yield* getSummaries(
    accountId,
    trashed.map((m) => m.id),
  );
});

export const untrashMessage = (accountId: string, messageId: string) =>
  getApiMessages(accountId, [messageId], STATE_FIELDS).pipe(
    Effect.flatMap((messages) => untrash(accountId, messages)),
  );

export const untrashThread = (accountId: string, threadId: string) =>
  threadMessages(accountId, threadId).pipe(
    Effect.flatMap((messages) =>
      untrash(
        accountId,
        messages.filter((m) => inThreadChange(labelsFor(accountId, m), [], ["TRASH"])),
      ),
    ),
  );

export const markRead = (accountId: string, messageIds: string[]) =>
  run(
    accountId,
    messageIds.map((id) => ({ method: "PATCH", url: messagePath(id), body: { isRead: true } })),
  );

/** As Outlook deletes from Deleted Items: gone from every folder, still in its Recover deleted items. */
export const deleteForever = (accountId: string, messageIds: string[]) =>
  run(
    accountId,
    messageIds.map((id) => ({ method: "DELETE", url: messagePath(id) })),
  );

const folderPath = (folderId: string) => `/me/mailFolders/${encodeURIComponent(folderId)}`;

export const emptyFolder = Effect.fnUntraced(function* (
  accountId: string,
  labelId: "SPAM" | "TRASH",
) {
  const mailbox = yield* readMailbox(accountId);
  const folders = mailbox.folders.filter((f) => f.labelId === labelId);
  const ids = new Set<string>();
  for (const folder of folders) {
    const listed = yield* askGraphAll(
      answers.withId,
      accountId,
      `${folderPath(folder.id)}/messages?$select=id&$top=500`,
    );
    for (const message of listed) ids.add(message.id);
  }
  yield* deleteForever(accountId, [...ids]);
  const root = mailbox.wellKnown[labelId === "TRASH" ? "deleteditems" : "junkemail"];
  yield* run(
    accountId,
    folders
      .filter((f) => f.parentId === root)
      .map((f) => ({ method: "DELETE", url: folderPath(f.id) })),
  );
  return [...ids];
});

const masterCategories = (accountId: string) =>
  Effect.map(askGraph(answers.categories, accountId, MASTER_CATEGORIES), ({ value = [] }) => value);

export const createLabel = Effect.fnUntraced(function* (accountId: string, name: string) {
  const created = yield* askGraph(answers.category, accountId, MASTER_CATEGORIES, {
    method: "POST",
    body: { displayName: name, color: "preset7" },
  });
  yield* readMailbox(accountId);
  const label: MailLabel = {
    id: categoryLabel(created.displayName),
    name: created.displayName,
    type: "user",
    unread: 0,
    total: 0,
    color: presetColor(created.color ?? "preset7"),
  };
  return label;
});

function messagesInCategory(accountId: string, name: string) {
  const filter = encodeURIComponent(`categories/any(c:c eq '${name.replace(/'/g, "''")}')`);
  return askGraphAll(
    answers.message,
    accountId,
    `/me/messages?$filter=${filter}&$select=id,categories&$top=100`,
  );
}

const renameCachedLabel = Effect.fnUntraced(function* (
  owner: MailboxSession,
  from: string,
  to: string,
) {
  yield* evaluate(owner.assertActive);
  const { accountId } = owner;
  yield* store.applyHistoryChanges(
    accountId,
    (yield* store.getMessageIdsForLabel(accountId, from)).flatMap((id) => [
      { kind: "labelsRemoved" as const, id, labelIds: [from] },
      { kind: "labelsAdded" as const, id, labelIds: [to] },
    ]),
  );
  renamePendingLabel(accountId, from, to);
}, undisturbed);

const retag = Effect.fnUntraced(function* (accountId: string, from: string, to: string | null) {
  const messages = yield* messagesInCategory(accountId, from);
  yield* run(
    accountId,
    messages.map((m) => {
      const categories = (m.categories ?? []).filter((c) => c !== from);
      if (to && !categories.includes(to)) categories.push(to);
      return { method: "PATCH", url: messagePath(m.id), body: { categories } };
    }),
  );
});

const categoryPath = (category: MasterCategory) =>
  `${MASTER_CATEGORIES}/${encodeURIComponent(category.id)}`;

const updateCategory = Effect.fnUntraced(function* (
  accountId: string,
  category: string,
  edit: LabelEdit,
) {
  const owner = mailboxSession(accountId);
  const all = yield* masterCategories(accountId);
  const own = all.find((c) => c.displayName === category);
  if (!own)
    return yield* Effect.fail(new Error(`The category ${category} isn't in Outlook anymore.`));
  const color = edit.color ? nearestPreset(edit.color.backgroundColor) : own.color;
  if (edit.name && edit.name !== category) {
    const nested = all.filter((c) => c.displayName.startsWith(`${category}/`));
    for (const old of [{ ...own, color }, ...nested]) {
      const displayName = edit.name + old.displayName.slice(category.length);
      if (!all.some((c) => c.displayName === displayName)) {
        const body = { displayName, color: old.color };
        yield* tellGraph(accountId, MASTER_CATEGORIES, { method: "POST", body });
      }
      yield* retag(accountId, old.displayName, displayName);
      yield* renameCachedLabel(owner, categoryLabel(old.displayName), categoryLabel(displayName));
      yield* tellGraph(accountId, categoryPath(old), { method: "DELETE" });
    }
  } else if (color !== own.color) {
    yield* tellGraph(accountId, categoryPath(own), { method: "PATCH", body: { color } });
  }
  yield* readMailbox(accountId);
});

function splitFolderName(name: string): { parent: string; leaf: string } {
  const cut = name.lastIndexOf("/");
  return { parent: name.slice(0, Math.max(0, cut)), leaf: name.slice(cut + 1) };
}

const renameFolder = Effect.fnUntraced(function* (
  accountId: string,
  folderId: string,
  name: string,
) {
  const owner = mailboxSession(accountId);
  const { folders } = yield* ensureMailbox(accountId);
  const folder = folders.find((f) => f.id === folderId);
  if (!folder) return yield* Effect.fail(new Error("That folder isn't in Outlook anymore."));
  const before = splitFolderName(folder.name);
  const { parent, leaf } = splitFolderName(name);
  let path = folderPath(folderId);
  if (parent !== before.parent) {
    const destinationId = parent ? folders.find((f) => f.name === parent)?.id : "msgfolderroot";
    if (!destinationId)
      return yield* Effect.fail(new Error(`There's no folder ${parent} to move it into.`));
    const moved = yield* askGraph(answers.withId, accountId, `${path}/move`, {
      method: "POST",
      body: { destinationId },
    });
    path = folderPath(moved.id);
  }
  if (leaf !== before.leaf)
    yield* tellGraph(accountId, path, { method: "PATCH", body: { displayName: leaf } });
  const after = yield* readMailbox(accountId);
  yield* undisturbed(
    Effect.gen(function* () {
      for (const old of folders.filter((f) => `${f.name}/`.startsWith(`${folder.name}/`))) {
        const renamed = name + old.name.slice(folder.name.length);
        const current = after.folders.find((f) => f.name === renamed) ?? old;
        if (current.id !== old.id)
          yield* renameCachedLabel(
            owner,
            `${FOLDER_PREFIX}${old.id}`,
            `${FOLDER_PREFIX}${current.id}`,
          );
      }
    }),
  );
});

export const updateLabel = Effect.fnUntraced(function* (accountId: string, edit: LabelEdit) {
  const category = categoryOf(edit.labelId);
  if (category !== null) return yield* updateCategory(accountId, category, edit);
  if (!edit.labelId.startsWith(FOLDER_PREFIX))
    return yield* Effect.fail(new Error("Outlook's own folders can't be renamed."));
  if (!edit.name) return;
  yield* renameFolder(accountId, edit.labelId.slice(FOLDER_PREFIX.length), edit.name);
});

const deleteCategory = Effect.fnUntraced(function* (accountId: string, category: string) {
  yield* retag(accountId, category, null);
  const own = (yield* masterCategories(accountId)).find((c) => c.displayName === category);
  if (own) yield* tellGraph(accountId, categoryPath(own), { method: "DELETE" });
});

const deleteFolder = Effect.fnUntraced(function* (accountId: string, folderId: string) {
  const owner = mailboxSession(accountId);
  const { folders } = yield* ensureMailbox(accountId);
  const folder = folders.find((f) => f.id === folderId);
  yield* tellGraph(accountId, folderPath(folderId), { method: "DELETE" });
  if (!folder) return;
  yield* undisturbed(
    Effect.gen(function* () {
      for (const child of folders.filter((f) => `${f.name}/`.startsWith(`${folder.name}/`)))
        yield* renameCachedLabel(owner, `${FOLDER_PREFIX}${child.id}`, "TRASH");
    }),
  );
});

export const deleteLabel = Effect.fnUntraced(function* (accountId: string, labelId: string) {
  const category = categoryOf(labelId);
  if (category !== null) yield* deleteCategory(accountId, category);
  else if (labelId.startsWith(FOLDER_PREFIX))
    yield* deleteFolder(accountId, labelId.slice(FOLDER_PREFIX.length));
  else return yield* Effect.fail(new Error("Outlook's own folders can't be deleted."));
  yield* readMailbox(accountId);
});

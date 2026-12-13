import { ARCHIVE_LABEL_ID, inThreadChange, SNOOZED_LABEL_ID } from "@otter/contracts";

import { logger } from "@otter/runtime/logger";
import * as store from "../../storage/mail-store.ts";
import { renamePendingLabel } from "../../storage/pending-label-writes.ts";
import type { MailLabel, MessageSummary } from "@otter/contracts/mail-model";
import type { LabelChange } from "../provider.ts";
import {
  categoryLabel,
  categoryOf,
  ensureMailbox,
  folderLabel,
  folderOfLabel,
  FOLDER_PREFIX,
  isSyncedFolder,
  labelsFor,
  nearestPreset,
  presetColor,
  readMailbox,
  wellKnownId,
} from "./folders.ts";
import {
  batchError,
  graph,
  graphAll,
  graphBatch,
  GRAPH_BETA,
  ok,
  type BatchRequest,
} from "@otter/runtime/connections/graph";
import { getApiMessages, messagePath, toSummary, type ApiMessage } from "./messages.ts";

const STATE_FIELDS = "id,parentFolderId,categories,isRead,flag,importance,isDraft,from";

async function run(accountId: string, requests: BatchRequest[]): Promise<void> {
  for (const answer of await graphBatch(accountId, requests)) {
    if (answer && !ok(answer) && answer.status !== 404) throw batchError(answer);
  }
}

function isOwnMail(accountId: string, message: ApiMessage): boolean {
  const current = folderLabel(accountId, message.parentFolderId);
  return (
    current === "SENT" ||
    current === "DRAFT" ||
    message.isDraft === true ||
    message.from?.emailAddress?.address?.toLowerCase() === accountId
  );
}

async function destination(
  accountId: string,
  message: ApiMessage,
  change: LabelChange,
  wholeThread: boolean,
): Promise<string | null> {
  const add = change.addLabelIds ?? [];
  const remove = change.removeLabelIds ?? [];
  const current = folderLabel(accountId, message.parentFolderId);
  const ownMail = isOwnMail(accountId, message);
  const target =
    add.find((l) => l === "TRASH") ??
    add.find((l) => l === "SPAM") ??
    add.find((l) => l.startsWith(FOLDER_PREFIX)) ??
    add.find((l) => l === ARCHIVE_LABEL_ID) ??
    add.find((l) => l === SNOOZED_LABEL_ID) ??
    add.find((l) => l === "INBOX");
  if (target) {
    if (target === current) return null;
    if (wholeThread && ownMail && target !== "TRASH") return null;
    return folderOfLabel(accountId, target);
  }
  if (current && remove.includes(current)) {
    if (current === "SPAM" || current === "TRASH" || current === ARCHIVE_LABEL_ID) {
      return wellKnownId(accountId, message.isDraft ? "drafts" : ownMail ? "sentitems" : "inbox");
    }
    if (current === "INBOX" || current.startsWith(FOLDER_PREFIX)) {
      return wellKnownId(accountId, "archive");
    }
  }
  return null;
}

function patchFor(message: ApiMessage, change: LabelChange): Record<string, unknown> | null {
  const add = new Set(change.addLabelIds ?? []);
  const remove = new Set(change.removeLabelIds ?? []);
  const patch: Record<string, unknown> = {};
  if (add.has("UNREAD") && message.isRead !== false) patch.isRead = false;
  if (remove.has("UNREAD") && message.isRead === false) patch.isRead = true;
  const flagged = message.flag?.flagStatus === "flagged";
  if (add.has("STARRED") && !flagged) patch.flag = { flagStatus: "flagged" };
  if (remove.has("STARRED") && flagged) patch.flag = { flagStatus: "notFlagged" };
  if (add.has("IMPORTANT") && message.importance !== "high") patch.importance = "high";
  if (remove.has("IMPORTANT") && message.importance === "high") patch.importance = "normal";
  const categories = new Set(message.categories ?? []);
  let edited = false;
  for (const id of add) {
    const name = categoryOf(id);
    if (name && !categories.has(name)) {
      categories.add(name);
      edited = true;
    }
  }
  for (const id of remove) {
    const name = categoryOf(id);
    if (name && categories.delete(name)) edited = true;
  }
  if (edited) patch.categories = [...categories];
  return Object.keys(patch).length > 0 ? patch : null;
}

/** True: a stranger's message going to Junk; false: one leaving it for the Inbox. */
async function junkMove(
  accountId: string,
  message: ApiMessage,
  to: string,
): Promise<boolean | null> {
  if (isOwnMail(accountId, message)) return null;
  if (to === (await wellKnownId(accountId, "junkemail"))) return true;
  const fromJunk = folderLabel(accountId, message.parentFolderId) === "SPAM";
  if (fromJunk && to === (await wellKnownId(accountId, "inbox"))) return false;
  return null;
}

/**
 * Junk and Not junk the way Outlook's own buttons do: the sender joins (or leaves) the
 * mailbox's Blocked senders, so what they send next lands in Junk too, which a move
 * alone doesn't do. Graph has this only in beta (deprecated, with no replacement that
 * blocks), so a refusal falls back to the plain move.
 */
async function markJunk(accountId: string, message: ApiMessage, junk: boolean): Promise<boolean> {
  const action = junk ? "markAsJunk" : "markAsNotJunk";
  try {
    await graph(accountId, `${GRAPH_BETA}${messagePath(message.id)}/${action}`, {
      method: "POST",
      body: junk ? { moveToJunk: true } : { moveToInbox: true },
    });
    return true;
  } catch (err) {
    logger.warn("outlook-writes", `${action} failed for ${accountId}; moving instead`, {
      error: (err as Error).message,
    });
    return false;
  }
}

async function apply(
  accountId: string,
  messages: ApiMessage[],
  change: LabelChange,
  wholeThread: boolean,
): Promise<void> {
  // Properties first: a move answers before Graph has finished with the message.
  const patches: BatchRequest[] = [];
  const moves: BatchRequest[] = [];
  const junkMarks: { message: ApiMessage; junk: boolean }[] = [];
  for (const message of messages) {
    const patch = patchFor(message, change);
    if (patch) patches.push({ method: "PATCH", url: messagePath(message.id), body: patch });
    const to = await destination(accountId, message, change, wholeThread);
    const junk = to ? await junkMove(accountId, message, to) : null;
    if (junk !== null) junkMarks.push({ message, junk });
    else if (to) {
      moves.push({
        method: "POST",
        url: `${messagePath(message.id)}/move`,
        body: { destinationId: to },
      });
    }
  }
  await run(accountId, patches);
  await Promise.all(
    junkMarks.map(async ({ message, junk }) => {
      if (await markJunk(accountId, message, junk)) return;
      const to = await wellKnownId(accountId, junk ? "junkemail" : "inbox");
      moves.push({
        method: "POST",
        url: `${messagePath(message.id)}/move`,
        body: { destinationId: to },
      });
    }),
  );
  await run(accountId, moves);
}

async function threadMessages(accountId: string, threadId: string): Promise<ApiMessage[]> {
  const filter = encodeURIComponent(`conversationId eq '${threadId.replace(/'/g, "''")}'`);
  const messages = await graphAll<ApiMessage>(
    accountId,
    `/me/messages?$filter=${filter}&$select=${STATE_FIELDS}&$top=100`,
  );
  return messages.filter((m) => isSyncedFolder(accountId, m.parentFolderId));
}

export async function modifyMessage(
  accountId: string,
  messageId: string,
  change: LabelChange,
): Promise<void> {
  const messages = await getApiMessages(accountId, [messageId], STATE_FIELDS);
  await apply(accountId, messages, change, false);
}

export async function modifyThread(
  accountId: string,
  threadId: string,
  change: LabelChange,
  from?: string,
): Promise<void> {
  const add = change.addLabelIds ?? [];
  const remove = change.removeLabelIds ?? [];
  const messages = (await threadMessages(accountId, threadId)).filter((m) =>
    inThreadChange(labelsFor(accountId, m), add, remove, from),
  );
  await apply(accountId, messages, change, !from);
}

export const trashMessage = (accountId: string, messageId: string) =>
  modifyMessage(accountId, messageId, { addLabelIds: ["TRASH"] });

export const trashThread = (accountId: string, threadId: string, from?: string) =>
  modifyThread(accountId, threadId, { addLabelIds: ["TRASH"] }, from);

async function untrash(accountId: string, messages: ApiMessage[]): Promise<MessageSummary[]> {
  const trashed = messages.filter((m) => folderLabel(accountId, m.parentFolderId) === "TRASH");
  await apply(accountId, trashed, { removeLabelIds: ["TRASH"] }, false);
  const ids = trashed.map((m) => m.id);
  return (await getApiMessages(accountId, ids)).map((m) => toSummary(accountId, m));
}

export async function untrashMessage(accountId: string, messageId: string) {
  return untrash(accountId, await getApiMessages(accountId, [messageId], STATE_FIELDS));
}

export async function untrashThread(accountId: string, threadId: string) {
  const messages = await threadMessages(accountId, threadId);
  return untrash(
    accountId,
    messages.filter((m) => inThreadChange(labelsFor(accountId, m), [], ["TRASH"])),
  );
}

export async function markRead(accountId: string, messageIds: string[]): Promise<void> {
  await run(
    accountId,
    messageIds.map((id) => ({ method: "PATCH", url: messagePath(id), body: { isRead: true } })),
  );
}

/** As Outlook deletes from Deleted Items: gone from every folder, still in its Recover deleted items. */
export async function deleteForever(accountId: string, messageIds: string[]): Promise<void> {
  await run(
    accountId,
    messageIds.map((id) => ({ method: "DELETE", url: messagePath(id) })),
  );
}

export async function emptyFolder(accountId: string, labelId: "SPAM" | "TRASH"): Promise<string[]> {
  const mailbox = await readMailbox(accountId);
  const folders = mailbox.folders.filter((f) => f.labelId === labelId);
  const ids = new Set<string>();
  for (const folder of folders) {
    const listed = await graphAll<{ id: string }>(
      accountId,
      `/me/mailFolders/${encodeURIComponent(folder.id)}/messages?$select=id&$top=500`,
    );
    for (const message of listed) ids.add(message.id);
  }
  await deleteForever(accountId, [...ids]);
  const root = mailbox.wellKnown[labelId === "TRASH" ? "deleteditems" : "junkemail"];
  await run(
    accountId,
    folders
      .filter((f) => f.parentId === root)
      .map((f) => ({ method: "DELETE", url: `/me/mailFolders/${encodeURIComponent(f.id)}` })),
  );
  return [...ids];
}

type MasterCategory = { id: string; displayName: string; color?: string };

async function masterCategories(accountId: string): Promise<MasterCategory[]> {
  return (
    (await graph<{ value?: MasterCategory[] }>(accountId, "/me/outlook/masterCategories")).value ??
    []
  );
}

export async function createLabel(accountId: string, name: string): Promise<MailLabel> {
  const created = await graph<MasterCategory>(accountId, "/me/outlook/masterCategories", {
    method: "POST",
    body: { displayName: name, color: "preset7" },
  });
  await readMailbox(accountId);
  return {
    id: categoryLabel(created.displayName),
    name: created.displayName,
    type: "user",
    unread: 0,
    total: 0,
    color: presetColor(created.color ?? "preset7"),
  };
}

async function messagesInCategory(accountId: string, name: string) {
  const filter = encodeURIComponent(`categories/any(c:c eq '${name.replace(/'/g, "''")}')`);
  return graphAll<{ id: string; categories?: string[] }>(
    accountId,
    `/me/messages?$filter=${filter}&$select=id,categories&$top=100`,
  );
}

function renameCachedLabel(accountId: string, from: string, to: string): void {
  store.applyHistoryChanges(
    accountId,
    store.getMessageIdsForLabel(accountId, from).flatMap((id) => [
      { kind: "labelsRemoved" as const, id, labelIds: [from] },
      { kind: "labelsAdded" as const, id, labelIds: [to] },
    ]),
  );
  renamePendingLabel(accountId, from, to);
}

async function retag(accountId: string, from: string, to: string | null): Promise<void> {
  const messages = await messagesInCategory(accountId, from);
  await run(
    accountId,
    messages.map((m) => {
      const categories = (m.categories ?? []).filter((c) => c !== from);
      if (to && !categories.includes(to)) categories.push(to);
      return { method: "PATCH", url: messagePath(m.id), body: { categories } };
    }),
  );
}

/**
 * Renames and/or recolors a label. Outlook can't rename a category, so a
 * renamed one is made anew and moved onto its messages (nested ones too,
 * "Old/child" → "New/child"). A folder is renamed, or moved under another.
 */
export async function updateLabel(
  accountId: string,
  params: {
    labelId: string;
    name?: string;
    color?: { backgroundColor: string; textColor: string };
  },
): Promise<void> {
  const category = categoryOf(params.labelId);
  if (category !== null) {
    const all = await masterCategories(accountId);
    const own = all.find((c) => c.displayName === category);
    if (!own) throw new Error(`The category ${category} isn't in Outlook anymore.`);
    const color = params.color ? nearestPreset(params.color.backgroundColor) : own.color;
    if (params.name && params.name !== category) {
      const nested = all.filter((c) => c.displayName.startsWith(`${category}/`));
      for (const old of [own, ...nested]) {
        const name = params.name + old.displayName.slice(category.length);
        if (!all.some((c) => c.displayName === name)) {
          await graph(accountId, "/me/outlook/masterCategories", {
            method: "POST",
            body: { displayName: name, color: old === own ? color : old.color },
          });
        }
        await retag(accountId, old.displayName, name);
        renameCachedLabel(accountId, categoryLabel(old.displayName), categoryLabel(name));
        await graph(accountId, `/me/outlook/masterCategories/${encodeURIComponent(old.id)}`, {
          method: "DELETE",
        });
      }
    } else if (color !== own.color) {
      await graph(accountId, `/me/outlook/masterCategories/${encodeURIComponent(own.id)}`, {
        method: "PATCH",
        body: { color },
      });
    }
    await readMailbox(accountId);
    return;
  }

  if (!params.labelId.startsWith(FOLDER_PREFIX))
    throw new Error("Outlook's own folders can't be renamed.");
  if (!params.name) return;
  const mailbox = await ensureMailbox(accountId);
  const folderId = params.labelId.slice(FOLDER_PREFIX.length);
  const folder = mailbox.folders.find((f) => f.id === folderId);
  if (!folder) throw new Error("That folder isn't in Outlook anymore.");
  const cut = params.name.lastIndexOf("/");
  const parentPath = cut < 0 ? "" : params.name.slice(0, cut);
  const leaf = params.name.slice(cut + 1);
  const currentParent = folder.name.includes("/")
    ? folder.name.slice(0, folder.name.lastIndexOf("/"))
    : "";
  let path = `/me/mailFolders/${encodeURIComponent(folderId)}`;
  if (parentPath !== currentParent) {
    const parent = parentPath
      ? mailbox.folders.find((f) => f.name === parentPath)?.id
      : "msgfolderroot";
    if (!parent) throw new Error(`There's no folder ${parentPath} to move it into.`);
    const moved = await graph<{ id: string }>(accountId, `${path}/move`, {
      method: "POST",
      body: { destinationId: parent },
    });
    path = `/me/mailFolders/${encodeURIComponent(moved.id)}`;
  }
  if (leaf !== folder.name.slice(folder.name.lastIndexOf("/") + 1)) {
    await graph(accountId, path, { method: "PATCH", body: { displayName: leaf } });
  }
  const after = await readMailbox(accountId);
  for (const old of mailbox.folders.filter(
    (f) => f.name === folder.name || f.name.startsWith(`${folder.name}/`),
  )) {
    const name = params.name + old.name.slice(folder.name.length);
    const current = after.folders.find((f) => f.name === name);
    if (current && current.id !== old.id)
      renameCachedLabel(accountId, `${FOLDER_PREFIX}${old.id}`, `${FOLDER_PREFIX}${current.id}`);
  }
}

export async function deleteLabel(accountId: string, labelId: string): Promise<void> {
  const category = categoryOf(labelId);
  if (category !== null) {
    await retag(accountId, category, null);
    const own = (await masterCategories(accountId)).find((c) => c.displayName === category);
    if (own) {
      await graph(accountId, `/me/outlook/masterCategories/${encodeURIComponent(own.id)}`, {
        method: "DELETE",
      });
    }
  } else if (labelId.startsWith(FOLDER_PREFIX)) {
    const mailbox = await ensureMailbox(accountId);
    const folder = mailbox.folders.find((f) => f.id === labelId.slice(FOLDER_PREFIX.length));
    await graph(
      accountId,
      `/me/mailFolders/${encodeURIComponent(labelId.slice(FOLDER_PREFIX.length))}`,
      {
        method: "DELETE",
      },
    );
    if (folder)
      for (const child of mailbox.folders.filter(
        (f) => f.name === folder.name || f.name.startsWith(`${folder.name}/`),
      )) {
        renameCachedLabel(accountId, `${FOLDER_PREFIX}${child.id}`, "TRASH");
      }
  } else {
    throw new Error("Outlook's own folders can't be deleted.");
  }
  await readMailbox(accountId);
}

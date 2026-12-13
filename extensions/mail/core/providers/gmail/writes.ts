import { mailboxSession } from "@otter/runtime/connections/session";
import type { LabelChange } from "../provider.ts";
import { listAllIds } from "./listing.ts";
import { fetchMetadataForIds } from "./messages.ts";
import { gmailFetch } from "./request.ts";

async function modify(accountId: string, path: string, change: LabelChange) {
  await gmailFetch(accountId, path + "/modify", {
    method: "POST",
    body: { addLabelIds: change.addLabelIds ?? [], removeLabelIds: change.removeLabelIds ?? [] },
  });
}

export function modifyMessage(accountId: string, messageId: string, change: LabelChange) {
  return modify(accountId, `/messages/${messageId}`, change);
}

export function modifyThread(accountId: string, threadId: string, change: LabelChange) {
  return modify(accountId, `/threads/${threadId}`, change);
}

export async function trashMessage(accountId: string, messageId: string) {
  await gmailFetch(accountId, `/messages/${messageId}/trash`, { method: "POST" });
}

export async function trashThread(accountId: string, threadId: string) {
  await gmailFetch(accountId, `/threads/${threadId}/trash`, { method: "POST" });
}

export async function untrashThread(accountId: string, threadId: string) {
  const owner = mailboxSession(accountId);
  const { messages } = await gmailFetch<{ messages?: { id: string }[] }>(
    accountId,
    `/threads/${threadId}/untrash`,
    {
      method: "POST",
    },
  );
  owner.assertActive();
  return fetchMetadataForIds(
    accountId,
    (messages ?? []).map((m) => m.id),
  );
}

export async function untrashMessage(accountId: string, messageId: string) {
  const owner = mailboxSession(accountId);
  await gmailFetch(accountId, `/messages/${messageId}/untrash`, { method: "POST" });
  owner.assertActive();
  return fetchMetadataForIds(accountId, [messageId]);
}

async function batch(accountId: string, ids: string[], action: "batchModify" | "batchDelete") {
  const owner = mailboxSession(accountId);
  for (let i = 0; i < ids.length; i += 1000) {
    owner.assertActive();
    await gmailFetch(accountId, `/messages/${action}`, {
      method: "POST",
      body: {
        ids: ids.slice(i, i + 1000),
        removeLabelIds: action === "batchModify" ? ["UNREAD"] : undefined,
      },
    });
  }
}

export function batchMarkRead(accountId: string, messageIds: string[]) {
  return batch(accountId, messageIds, "batchModify");
}

export function batchDeleteMessages(accountId: string, messageIds: string[]) {
  return batch(accountId, messageIds, "batchDelete");
}

export async function emptyFolder(accountId: string, labelId: "SPAM" | "TRASH") {
  const owner = mailboxSession(accountId);
  // Cached mail may have been restored elsewhere. Delete only after a complete listing.
  const ids = await listAllIds(accountId, labelId);
  owner.assertActive();
  await batchDeleteMessages(accountId, ids);
  return ids;
}

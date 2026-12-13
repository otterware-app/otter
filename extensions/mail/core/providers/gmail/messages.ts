import type { MessageDetail, MessageSummary } from "@otter/contracts/mail-model";
import { fromBase64 } from "@otter/shared/bytes";
import { mapPool } from "@otter/runtime/pool";
import { mailboxSession } from "@otter/runtime/connections/session";
import type { Opened } from "../provider.ts";
import { detailOf, headerValue, mapMessageSummary, type GmailMessage } from "./decode.ts";
import { GmailApiError } from "./errors.ts";
import { gmailFetch } from "./request.ts";

const SUMMARY_HEADERS = ["From", "To", "Cc", "Subject", "Date", "Message-ID", "References"];

function metadata(accountId: string, messageId: string, headers: string[]) {
  const query = new URLSearchParams({ format: "metadata" });
  for (const name of headers) query.append("metadataHeaders", name);
  return gmailFetch<GmailMessage>(accountId, `/messages/${messageId}?${query}`);
}

async function ifPresent<T>(promise: Promise<T>) {
  try {
    return await promise;
  } catch (error) {
    // A purge between history and fetch must not keep the sync cursor stuck.
    if (error instanceof GmailApiError && error.status === 404) return null;
    throw error;
  }
}

export async function getUnsubscribeHeaders(accountId: string, messageId: string) {
  const msg = await ifPresent(
    metadata(accountId, messageId, ["List-Unsubscribe", "List-Unsubscribe-Post"]),
  );
  return {
    listUnsubscribe: msg ? headerValue(msg, "List-Unsubscribe") : "",
    oneClick:
      !!msg && /List-Unsubscribe=One-Click/i.test(headerValue(msg, "List-Unsubscribe-Post")),
  };
}

export async function fetchReplyHeaders(accountId: string, messageId: string) {
  const msg = await metadata(accountId, messageId, ["Message-ID", "References"]);
  return {
    messageIdHeader: headerValue(msg, "Message-ID") || null,
    referencesHeader: headerValue(msg, "References") || null,
  };
}

export async function getMessage(
  accountId: string,
  messageId: string,
  opened?: Opened,
): Promise<MessageDetail> {
  const msg = await gmailFetch<GmailMessage>(accountId, `/messages/${messageId}?format=full`, {
    opened,
  });
  return detailOf(msg);
}

export async function getThread(accountId: string, threadId: string): Promise<MessageDetail[]> {
  const thread = await gmailFetch<{ messages?: GmailMessage[] }>(
    accountId,
    `/threads/${threadId}?format=full`,
  );
  return (thread.messages ?? []).map(detailOf);
}

async function fetchBatch<T extends MessageSummary>(
  accountId: string,
  ids: string[],
  read: (id: string) => Promise<T>,
): Promise<T[]> {
  const owner = mailboxSession(accountId);
  const rows = await mapPool(ids, 6, async (id) => {
    owner.assertActive();
    return ifPresent(read(id));
  });
  owner.assertActive();
  return rows.filter((row): row is T => row !== null);
}

export function fetchMetadataForIds(accountId: string, ids: string[]): Promise<MessageSummary[]> {
  return fetchBatch(accountId, ids, async (id) =>
    mapMessageSummary(await metadata(accountId, id, SUMMARY_HEADERS)),
  );
}

export function fetchMessagesForIds(accountId: string, ids: string[]): Promise<MessageDetail[]> {
  return fetchBatch(accountId, ids, (id) => getMessage(accountId, id));
}

export async function fetchAttachment(
  accountId: string,
  messageId: string,
  attachmentId: string,
): Promise<Uint8Array> {
  const { data } = await gmailFetch<{ data?: string }>(
    accountId,
    `/messages/${messageId}/attachments/${attachmentId}`,
  );
  if (data === undefined) throw new Error(`Attachment ${attachmentId} returned no data.`);
  return fromBase64(data);
}

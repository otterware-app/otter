import type { MailAccount } from "@otter/contracts/mail-model";
import { toBase64Url, utf8Encode } from "@otter/shared/bytes";
import { getAccount } from "@otter/runtime/connections/account-store";
import { buildMime, completeAddresses, newMessageIdHeader, senderOf } from "../../outgoing.ts";
import { mailboxSession } from "@otter/runtime/connections/session";
import { SendUncertain, type DraftSave, type OutgoingMail } from "../provider.ts";
import { gmailFetch } from "./request.ts";

function encodeMessage(raw: string, threadId?: string) {
  return { raw: toBase64Url(utf8Encode(raw)), threadId };
}

function compose(
  accountId: string,
  account: MailAccount | null,
  mail: OutgoingMail,
  messageId?: string,
) {
  const draft = !messageId;
  const from = account
    ? senderOf(account, mail.from, { name: account.name, draft }).from
    : accountId;
  const raw = buildMime({
    ...mail,
    from,
    messageId,
    to: draft ? completeAddresses(mail.to) : mail.to,
    cc: draft && mail.cc ? completeAddresses(mail.cc) : mail.cc,
    bcc: draft && mail.bcc ? completeAddresses(mail.bcc) : mail.bcc,
  });
  return encodeMessage(raw, mail.threadId);
}

async function deliver(
  accountId: string,
  params: OutgoingMail,
  draftId?: string,
): Promise<{ ok: true; messageId?: string }> {
  const owner = mailboxSession(accountId);
  const account = await getAccount(accountId);
  owner.assertActive();
  const messageId = newMessageIdHeader(account?.email ?? accountId);
  const message = compose(accountId, account, params, messageId);
  try {
    const sent = await gmailFetch<{ id?: string }>(
      accountId,
      draftId ? "/drafts/send" : "/messages/send",
      {
        method: "POST",
        body: draftId ? { id: draftId, message } : message,
      },
    );
    return { ok: true, messageId: sent.id };
  } catch (error) {
    if (!(error instanceof SendUncertain) || !owner.current()) throw error;
    const q = encodeURIComponent(`rfc822msgid:${messageId} in:sent`);
    const found = await gmailFetch<{ messages?: { id: string }[] }>(
      accountId,
      `/messages?q=${q}&maxResults=1`,
    ).catch(() => undefined);
    const id = found?.messages?.[0]?.id;
    if (id && owner.current()) return { ok: true, messageId: id };
    throw error;
  }
}

export function sendMessage(accountId: string, params: OutgoingMail) {
  return deliver(accountId, params);
}

export function sendDraft(accountId: string, draftId: string, params: OutgoingMail) {
  return deliver(accountId, params, draftId);
}

export async function sendRawMessage(accountId: string, raw: string, threadId?: string) {
  await gmailFetch(accountId, "/messages/send", {
    method: "POST",
    body: encodeMessage(raw, threadId),
  });
}

export async function saveDraft(accountId: string, params: DraftSave) {
  const owner = mailboxSession(accountId);
  const account = await getAccount(accountId);
  owner.assertActive();
  const message = compose(accountId, account, params);
  const { draftId } = params;
  const saved = await gmailFetch<{ id: string; message?: { id?: string; threadId?: string } }>(
    accountId,
    draftId ? `/drafts/${draftId}` : "/drafts",
    { method: draftId ? "PUT" : "POST", body: { id: draftId || undefined, message } },
  );
  return {
    draftId: saved.id,
    messageId: saved.message?.id,
    threadId: saved.message?.threadId,
  };
}

import { mailboxSession } from "@otter/runtime/connections/session";
import { DraftChanged } from "../provider.ts";
import { GmailApiError } from "./errors.ts";
import { gmailFetch, gmailPages } from "./request.ts";

type Draft = { id: string; message?: { id?: string } };
type DraftList = { drafts?: Draft[]; nextPageToken?: string };
type DraftId = { draftId: string; messageId: string };

export async function getDraftVersion(accountId: string, draftId: string): Promise<string | null> {
  try {
    const draft = await gmailFetch<Draft>(accountId, `/drafts/${draftId}?format=minimal`);
    return draft.message?.id ?? null;
  } catch (error) {
    if (error instanceof GmailApiError && error.status === 404) return null;
    throw error;
  }
}

function draftPages(accountId: string) {
  return gmailPages(accountId, (pageToken) => {
    const query = new URLSearchParams({ maxResults: "100" });
    if (pageToken) query.set("pageToken", pageToken);
    return gmailFetch<DraftList>(accountId, `/drafts?${query}`);
  });
}

export async function listDraftIds(accountId: string) {
  const drafts: DraftId[] = [];
  let pages = 0;
  let complete = true;
  for await (const page of draftPages(accountId)) {
    for (const { id, message } of page.drafts ?? []) {
      if (message?.id) drafts.push({ draftId: id, messageId: message.id });
      else complete = false;
    }
    // A short page may still have a continuation. A partial list proves presence only.
    if (++pages === 5 && page.nextPageToken) return { drafts, complete: false };
  }
  return { drafts, complete };
}

export async function findDraftIdByMessageId(
  accountId: string,
  messageId: string,
): Promise<string | null> {
  for await (const page of draftPages(accountId)) {
    const own = page.drafts?.find((d) => d.message?.id === messageId);
    if (own) return own.id;
  }
  return null;
}

export async function deleteDraft(accountId: string, draftId: string, expectRevision?: string) {
  const owner = mailboxSession(accountId);
  const messageId = await getDraftVersion(accountId, draftId);
  owner.assertActive();
  if (expectRevision && messageId !== expectRevision) throw new DraftChanged();
  await gmailFetch(accountId, `/drafts/${draftId}`, { method: "DELETE" });
  return { ok: true, messageId: messageId ?? undefined };
}

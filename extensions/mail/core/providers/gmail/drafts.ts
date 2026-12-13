import { mailboxSession } from "@otter/runtime/connections/session";
import { DraftChanged } from "../provider.ts";
import { GmailApiError } from "./errors.ts";
import { gmailFetch, gmailPages } from "./request.ts";

type Draft = { id: string; message?: { id?: string; threadId?: string } };
type DraftList = { drafts?: Draft[]; nextPageToken?: string };
type DraftId = { draftId: string; messageId: string; threadId?: string };

export async function getDraftVersion(accountId: string, draftId: string): Promise<string | null> {
  try {
    const draft = await gmailFetch<Draft>(accountId, `/drafts/${draftId}?format=minimal`);
    return draft.message?.id ?? null;
  } catch (error) {
    if (error instanceof GmailApiError && error.status === 404) return null;
    throw error;
  }
}

export async function listDraftIds(accountId: string) {
  const drafts: DraftId[] = [];
  let pages = 0;
  let complete = true;
  const listing = gmailPages(accountId, (pageToken) => {
    const query = new URLSearchParams({ maxResults: "100" });
    if (pageToken) query.set("pageToken", pageToken);
    return gmailFetch<DraftList>(accountId, `/drafts?${query}`);
  });
  for await (const page of listing) {
    for (const { id, message } of page.drafts ?? []) {
      if (message?.id)
        drafts.push({ draftId: id, messageId: message.id, threadId: message.threadId });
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
  threadId?: string,
): Promise<string | null> {
  const { drafts, complete } = await listDraftIds(accountId);
  const own = drafts.find((d) => d.messageId === messageId);
  if (own) return own.draftId;
  // Draft updates mint new message IDs. Fall back only if the owning thread is unambiguous.
  if (!threadId || !complete) return null;
  const inThread = drafts.filter((d) => d.threadId === threadId);
  return inThread.length === 1 ? inThread[0]!.draftId : null;
}

export async function deleteDraft(accountId: string, draftId: string, expectRevision?: string) {
  const owner = mailboxSession(accountId);
  const messageId = await getDraftVersion(accountId, draftId);
  owner.assertActive();
  if (expectRevision && messageId !== expectRevision) throw new DraftChanged();
  await gmailFetch(accountId, `/drafts/${draftId}`, { method: "DELETE" });
  return { ok: true, messageId: messageId ?? undefined };
}

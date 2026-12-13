import { GmailApiError } from "./errors.ts";
import { gmailFetch } from "./request.ts";

export async function getProfile(accountId: string) {
  const profile = await gmailFetch<{ historyId?: string; messagesTotal?: number }>(
    accountId,
    "/profile",
  );
  return { historyId: profile.historyId ?? "", messagesTotal: profile.messagesTotal ?? 0 };
}

export interface GmailHistoryPage {
  historyId?: string;
  nextPageToken?: string;
  history?: {
    messagesAdded?: { message: { id: string } }[];
    messagesDeleted?: { message: { id: string } }[];
    labelsAdded?: { message: { id: string }; labelIds: string[] }[];
    labelsRemoved?: { message: { id: string }; labelIds: string[] }[];
  }[];
}

export async function listHistory(
  accountId: string,
  startHistoryId: string,
  pageToken?: string,
): Promise<GmailHistoryPage> {
  const query = new URLSearchParams();
  query.set("startHistoryId", startHistoryId);
  query.set("maxResults", "500");
  if (pageToken) query.set("pageToken", pageToken);
  return gmailFetch<GmailHistoryPage>(accountId, `/history?${query}`);
}

export function isHistoryExpiredError(err: unknown): boolean {
  return err instanceof GmailApiError && err.status === 404;
}

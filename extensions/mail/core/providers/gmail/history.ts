import { z } from "zod";
import { GmailApiError } from "./errors.ts";
import { askGmail } from "./request.ts";

const profile = z.object({ historyId: z.string().nullish(), messagesTotal: z.number().nullish() });
export const getProfile = (accountId: string) => askGmail(profile, accountId, "/profile");

const change = z.object({ message: z.object({ id: z.string() }) });
const labels = change.extend({ labelIds: z.array(z.string()) });
const history = z.object({
  historyId: z.string().nullish(),
  nextPageToken: z.string().nullish(),
  history: z
    .array(
      z.object({
        messagesAdded: z.array(change).nullish(),
        messagesDeleted: z.array(change).nullish(),
        labelsAdded: z.array(labels).nullish(),
        labelsRemoved: z.array(labels).nullish(),
      }),
    )
    .nullish(),
});
export type GmailHistoryPage = z.infer<typeof history>;

export function listHistory(accountId: string, startHistoryId: string, pageToken?: string) {
  const query = new URLSearchParams();
  query.set("startHistoryId", startHistoryId);
  query.set("maxResults", "500");
  if (pageToken) query.set("pageToken", pageToken);
  return askGmail(history, accountId, `/history?${query}`);
}

export function isHistoryExpiredError(err: unknown): boolean {
  return err instanceof GmailApiError && err.status === 404;
}

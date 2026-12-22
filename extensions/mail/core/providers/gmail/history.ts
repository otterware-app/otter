import * as S from "effect/Schema";
import { GmailApiError } from "./errors.ts";
import { askGmail } from "./request.ts";

const profile = S.Struct({
  historyId: S.optional(S.NullOr(S.String)),
  messagesTotal: S.optional(S.NullOr(S.Finite)),
});
const readProfile = S.decodeUnknownEffect(profile);
export const getProfile = (accountId: string) => askGmail(readProfile, accountId, "/profile");

const change = S.Struct({ message: S.Struct({ id: S.String }) });
const labels = S.Struct({ ...change.fields, labelIds: S.mutable(S.Array(S.String)) });
const history = S.Struct({
  historyId: S.optional(S.NullOr(S.String)),
  nextPageToken: S.optional(S.NullOr(S.String)),
  history: S.optional(
    S.NullOr(
      S.mutable(
        S.Array(
          S.Struct({
            messagesAdded: S.optional(S.NullOr(S.mutable(S.Array(change)))),
            messagesDeleted: S.optional(S.NullOr(S.mutable(S.Array(change)))),
            labelsAdded: S.optional(S.NullOr(S.mutable(S.Array(labels)))),
            labelsRemoved: S.optional(S.NullOr(S.mutable(S.Array(labels)))),
          }),
        ),
      ),
    ),
  ),
});
const readHistory = S.decodeUnknownEffect(history);
export type GmailHistoryPage = typeof history.Type;

export function listHistory(accountId: string, startHistoryId: string, pageToken?: string) {
  const query = new URLSearchParams();
  query.set("startHistoryId", startHistoryId);
  query.set("maxResults", "500");
  if (pageToken) query.set("pageToken", pageToken);
  return askGmail(readHistory, accountId, `/history?${query}`);
}

export function isHistoryExpiredError(err: unknown): boolean {
  return err instanceof GmailApiError && err.reason._tag === "ProviderNotFound";
}

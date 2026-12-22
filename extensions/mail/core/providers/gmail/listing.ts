import * as Effect from "effect/Effect";
import { evaluate } from "@otter/runtime/effects";
import { mailActivity } from "../../activity.ts";
import * as answers from "./answers.ts";
import { askGmail } from "./request.ts";

type PageParams = {
  pageToken?: string;
  maxResults?: number;
  labelIds?: string[];
  spamTrash?: boolean;
};

export function listMessageIdsPage(accountId: string, params: PageParams) {
  const query = new URLSearchParams();
  query.set("maxResults", String(params.maxResults ?? 500));
  if (params.spamTrash !== false) query.set("includeSpamTrash", "true");
  for (const lid of params.labelIds ?? []) query.append("labelIds", lid);
  if (params.pageToken) query.set("pageToken", params.pageToken);
  return askGmail(answers.readListing, accountId, `/messages?${query}`).pipe(
    Effect.map(({ messages = [], nextPageToken, resultSizeEstimate = 0 }) => ({
      ids: messages.map((m) => m.id),
      nextPageToken,
      resultSizeEstimate,
    })),
  );
}

export function searchMailPage(accountId: string, q: string, pageToken?: string, maxResults = 50) {
  const query = new URLSearchParams({ q, maxResults: String(maxResults) });
  if (/\b(in|label):(spam|trash|anywhere)\b/i.test(q)) query.set("includeSpamTrash", "true");
  if (pageToken) query.set("pageToken", pageToken);
  return askGmail(answers.readSearchPage, accountId, `/messages?${query}`).pipe(
    Effect.map(({ messages: refs = [], nextPageToken, resultSizeEstimate = 0 }) => ({
      refs,
      nextPageToken,
      resultSizeEstimate,
    })),
  );
}

export const listAllIds = Effect.fnUntraced(function* (accountId: string, labelId?: string) {
  const assertActive = evaluate(mailActivity(accountId).assertActive);
  const ids = new Set<string>();
  const seen = new Set<string>();
  let pageToken: string | undefined;
  do {
    yield* assertActive;
    const page: Effect.Success<ReturnType<typeof listMessageIdsPage>> = yield* listMessageIdsPage(
      accountId,
      { pageToken, labelIds: labelId ? [labelId] : undefined },
    );
    yield* assertActive;
    for (const id of page.ids) ids.add(id);
    pageToken = page.nextPageToken;
    if (pageToken && seen.has(pageToken))
      return yield* Effect.fail(new Error("Gmail repeated a page token."));
    if (pageToken) seen.add(pageToken);
  } while (pageToken);
  return [...ids];
});

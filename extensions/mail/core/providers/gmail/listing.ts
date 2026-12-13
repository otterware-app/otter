import { gmailFetch, gmailPages } from "./request.ts";

type Listing = {
  messages?: { id: string; threadId: string }[];
  nextPageToken?: string;
  resultSizeEstimate?: number;
};

export async function listMessageIdsPage(
  accountId: string,
  params: { pageToken?: string; maxResults?: number; labelIds?: string[]; spamTrash?: boolean },
): Promise<{ ids: string[]; nextPageToken?: string; resultSizeEstimate: number }> {
  const query = new URLSearchParams();
  query.set("maxResults", String(params.maxResults ?? 500));
  if (params.spamTrash !== false) query.set("includeSpamTrash", "true");
  for (const lid of params.labelIds ?? []) query.append("labelIds", lid);
  if (params.pageToken) query.set("pageToken", params.pageToken);

  const list = await gmailFetch<Listing>(accountId, `/messages?${query}`);

  return {
    ids: (list.messages ?? []).map((m) => m.id),
    nextPageToken: list.nextPageToken,
    resultSizeEstimate: list.resultSizeEstimate ?? 0,
  };
}

export async function searchMailPage(
  accountId: string,
  q: string,
  pageToken?: string,
  maxResults = 50,
): Promise<{
  refs: { id: string; threadId: string }[];
  nextPageToken?: string;
  resultSizeEstimate: number;
}> {
  const query = new URLSearchParams({ q, maxResults: String(maxResults) });
  if (/\b(in|label):(spam|trash|anywhere)\b/i.test(q)) query.set("includeSpamTrash", "true");
  if (pageToken) query.set("pageToken", pageToken);
  const list = await gmailFetch<Listing>(accountId, `/messages?${query}`);
  return {
    refs: list.messages ?? [],
    nextPageToken: list.nextPageToken,
    resultSizeEstimate: list.resultSizeEstimate ?? 0,
  };
}

export async function listAllIds(accountId: string, labelId?: string) {
  const ids = new Set<string>();
  const pages = gmailPages(accountId, (pageToken) =>
    listMessageIdsPage(accountId, {
      pageToken,
      labelIds: labelId ? [labelId] : undefined,
    }),
  );
  for await (const page of pages) {
    for (const id of page.ids) ids.add(id);
  }
  return [...ids];
}

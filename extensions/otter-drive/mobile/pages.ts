import type { QueryClient } from "@tanstack/react-query";
import type { VersionRef } from "./document.ts";

export type Page = { href: string; type: string };

const pageKey = ({ owner, id, folderId, version }: VersionRef) => [
  "otter-drive",
  "page",
  id,
  version,
  owner,
  folderId,
];

// The content host's cookie lasts four hours. Don't restore near its expiry.
const OPENED_FOR = 3.5 * 60 * 60_000;

export function openedPage(client: QueryClient, target: VersionRef): Page | null {
  const query = client.getQueryCache().find<Page>({ queryKey: pageKey(target) });
  return query && !query.isStaleByTime(OPENED_FOR) ? (query.state.data ?? null) : null;
}

function restorable(id: string, link: string, page: Page) {
  try {
    const at = new URL(page.href);
    const prefix = `/raw/a/${id}/`;
    return (
      (at.protocol === "https:" || at.protocol === "http:") &&
      !at.username &&
      !at.password &&
      !!page.type &&
      at.origin === new URL(link).origin &&
      at.pathname.startsWith(prefix) &&
      at.pathname.slice(prefix.length).indexOf("/") > 0
    );
  } catch {
    return false;
  }
}

/** An older WebView may finish after a retry, an account switch, or a more recent opening. */
export function pageVisit(client: QueryClient, target: VersionRef, current: () => boolean) {
  const queryKey = pageKey(target);
  let state = client.getQueryState(queryKey);
  const unchanged = () => current() && client.getQueryState(queryKey) === state;
  const opened = openedPage(client, target);
  return {
    opened,
    current,
    forget() {
      if (unchanged()) client.removeQueries({ queryKey, exact: true });
    },
    remember(link: string, page: Page) {
      if (!unchanged() || !restorable(target.id, link, page)) return;
      client.setQueryDefaults(["otter-drive", "page"], { gcTime: OPENED_FOR });
      client.setQueryData(queryKey, page);
      state = client.getQueryState(queryKey);
    },
  };
}

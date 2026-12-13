export const SEARCH_MAILBOX = "__search__";

export const CHATS_SPACE = "__chats__";

export const CALENDAR_SPACE = "__calendar__";

export const BROWSER_SPACE = "__browser__";

/**
 * Each mode is the first segment: /mail/<mailbox>/<label>, /agents/<chat>, /calendar/<day>,
 * /browser/<home|tab>/<tab>, /<workspace>/<location> (/drive/…). Before Otter, mailboxes had no /mail prefix and Agents was
 * /chats: those addresses (old tabs, links, bookmarks) redirect.
 */
const SPACE_SEGMENTS = new Map([
  ["agents", CHATS_SPACE],
  ["chats", CHATS_SPACE],
  ["calendar", CALENDAR_SPACE],
  ["browser", BROWSER_SPACE],
]);
export const isSpaceId = (id: string) => /^__[a-z0-9-]+__$/.test(id);
/** An extension's workspace's space: `/drive` is `__drive__`. */
export const workspaceSpace = (id: string) => `__${id}__`;
/** `isWorkspace`: whether a segment names one of the extensions' workspaces. */
export const toSpace = (segment: string, isWorkspace: (segment: string) => boolean) =>
  SPACE_SEGMENTS.get(segment) ?? (isWorkspace(segment) ? workspaceSpace(segment) : segment);
export const fromSpace = (id: string) =>
  id === CHATS_SPACE ? "agents" : (/^__([a-z0-9-]+)__$/.exec(id)?.[1] ?? id);
export const toLabel = (segment: string, mailbox: string) =>
  segment === "search" && !isSpaceId(mailbox) ? SEARCH_MAILBOX : segment;
export const fromLabel = (id: string, mailbox: string) =>
  isSpaceId(mailbox) ? id : (/^__([a-z]+)__$/.exec(id)?.[1] ?? id);

export type MessageSearch = { account?: string; message?: string };

const encode = (segment: string) => encodeURIComponent(segment).replaceAll("%40", "@");

export const searchString = (search: Record<string, string | undefined>) => {
  const entries = Object.entries(search).filter((e): e is [string, string] => e[1] !== undefined);
  const query = new URLSearchParams(entries).toString().replaceAll("%40", "@");
  return query ? `?${query}` : "";
};

/** The address of a place: a mailbox's label or message, or a mode's (Agents, Calendar, a workspace) location and item. */
export function placeHref(
  mailbox: string,
  label: string,
  messageId?: string | null,
  search: MessageSearch = {},
): string {
  const head = isSpaceId(mailbox) ? [fromSpace(mailbox)] : ["mail", mailbox];
  const parts = [...head, fromLabel(label, mailbox), ...(messageId ? [messageId] : [])];
  return `/${parts.map(encode).join("/")}${messageId ? searchString(search) : ""}`;
}

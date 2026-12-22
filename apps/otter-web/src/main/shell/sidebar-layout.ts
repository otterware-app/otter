import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import { useSyncExternalStore } from "react";
import { setSyncedPreference } from "@otter/client/preferences";

export type FolderVisibility = "always" | "badged" | "never";
export type BadgeStyle = "count" | "dot";
/** With several mailboxes: one at a time and a switcher, or each with its folders, one under another. */
export type MailboxesShown = "all" | "one";

/** Which folders a mailbox shows and in what order, by folder id. */
export type FolderLayout = {
  /** Folder ids moved from the default order; one not in it follows the one before it there. */
  order: string[];
  visibility: Partial<Record<string, FolderVisibility>>;
};

/**
 * The mail sidebar, Linear's "Customize sidebar": every mailbox's folders, but for the mailboxes
 * (by tab id) with their own.
 */
export type SidebarLayout = FolderLayout & {
  badge: BadgeStyle;
  mailboxes: MailboxesShown;
  own: Record<string, FolderLayout>;
};

const KEY = "mail:sidebar";
const VISIBILITIES: ReadonlySet<string> = new Set(["always", "badged", "never"]);

// Daily places always; Drafts and Junk only with something in them; Important (Gmail's) under More,
// as in Gmail. Starred is Flagged and All Mail is Archive where the provider has those instead.
const DEFAULT_VISIBILITY: Partial<Record<string, FolderVisibility>> = {
  DRAFT: "badged",
  SPAM: "badged",
  IMPORTANT: "never",
};

export const visibilityOf = (folders: FolderLayout, id: string): FolderVisibility =>
  folders.visibility[id] ?? DEFAULT_VISIBILITY[id] ?? "always";

/** A mailbox's folders: its own layout, or every mailbox's. */
export const foldersOf = (layout: SidebarLayout, mailboxId: string): FolderLayout =>
  layout.own[mailboxId] ?? layout;

let cached: { raw: string | null; layout: SidebarLayout } | undefined;

const readLayout = S.decodeUnknownSync(S.fromJsonString(S.Record(recordKey, S.Unknown)));
const isFields = S.is(S.Record(recordKey, S.Unknown));
function parseFolders(value: unknown): FolderLayout {
  const { order, visibility } = isFields(value) ? value : {};
  return {
    order: Array.isArray(order) ? order.filter((id): id is string => typeof id === "string") : [],
    visibility:
      visibility && typeof visibility === "object"
        ? Object.fromEntries(
            Object.entries(visibility).filter(
              (entry): entry is [string, FolderVisibility] =>
                typeof entry[1] === "string" && VISIBILITIES.has(entry[1]),
            ),
          )
        : {},
  };
}

function read(): SidebarLayout {
  const raw = localStorage.getItem(KEY);
  if (cached?.raw === raw) return cached.layout;
  let value: Partial<Record<keyof SidebarLayout, unknown>> = {};
  try {
    value = readLayout(raw ?? "{}");
  } catch {}
  const own = value.own && typeof value.own === "object" ? value.own : {};
  const layout: SidebarLayout = {
    ...value,
    badge: value.badge === "dot" ? "dot" : "count",
    mailboxes: value.mailboxes === "all" ? "all" : "one",
    ...parseFolders(value),
    own: Object.fromEntries(Object.entries(own).map(([id, f]) => [id, parseFolders(f)])),
  };
  cached = { raw, layout };
  return layout;
}

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export const getSidebarLayout = read;

export function useSidebarLayout(): SidebarLayout {
  return useSyncExternalStore(subscribe, read);
}

export function setSidebarLayout(next: SidebarLayout): void {
  setSyncedPreference(KEY, JSON.stringify(next));
  for (const listener of listeners) listener();
}

/** `ids` (in their default order) in the saved one. */
export function arrangeFolders(ids: readonly string[], order: readonly string[]): string[] {
  const arranged = order.filter((id) => ids.includes(id));
  ids.forEach((id, i) => {
    if (arranged.includes(id)) return;
    const before = i === 0 ? -1 : arranged.indexOf(ids[i - 1]!);
    arranged.splice(before + 1, 0, id);
  });
  return arranged;
}

/** What SkRow shows for a count, in the chosen style. */
export const badgeProps = (count: number, style: BadgeStyle) =>
  style === "dot" ? { dot: count > 0 } : { badge: count };

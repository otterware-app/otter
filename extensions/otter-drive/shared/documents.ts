import type { QueryClient } from "@tanstack/react-query";

import {
  driveApi,
  driveLabel,
  type DriveArtifact,
  type DriveFolder,
  type DrivePreview,
} from "./api";

export type Kind = "documents" | "spreadsheets" | "pages" | "pdfs" | "images" | "videos" | "other";

export const KINDS: Record<Kind, { label: string; one: string }> = {
  documents: { label: "Documents", one: "Document" },
  spreadsheets: { label: "Spreadsheets", one: "Spreadsheet" },
  pages: { label: "Web pages", one: "Web page" },
  pdfs: { label: "PDFs", one: "PDF" },
  images: { label: "Images", one: "Image" },
  videos: { label: "Videos", one: "Video" },
  other: { label: "Other files", one: "File" },
};

const KIND_BY_EXTENSION: Record<string, Kind> = {
  md: "documents",
  markdown: "documents",
  txt: "documents",
  csv: "spreadsheets",
  tsv: "spreadsheets",
  xlsx: "spreadsheets",
  html: "pages",
  htm: "pages",
  pdf: "pdfs",
  png: "images",
  jpg: "images",
  jpeg: "images",
  gif: "images",
  webp: "images",
  svg: "images",
  mp4: "videos",
  m4v: "videos",
  webm: "videos",
  mov: "videos",
  ogv: "videos",
};

export const kindOf = (a: DriveArtifact): Kind =>
  KIND_BY_EXTENSION[a.current?.entryPath.split(".").pop()?.toLowerCase() ?? ""] ?? "other";

export type Sort = "updated" | "az" | "za";
export const SORTS: Record<Sort, string> = {
  updated: "Last updated",
  az: "Name, A to Z",
  za: "Name, Z to A",
};

export type Filters = {
  kind: Kind | null;
  recent: boolean;
  archived: boolean;
  query: string;
  sort: Sort;
};

export const NO_FILTERS: Filters = {
  kind: null,
  recent: false,
  archived: false,
  query: "",
  sort: "updated",
};

export const filtering = (f: Filters) => Boolean(f.query || f.kind || f.recent);

const WEEK = 7 * 86_400_000;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const byName = (a: string, b: string) => collator.compare(a, b);

function matcher(query: string) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return (text: string) => words.every((w) => text.toLowerCase().includes(w));
}

/** The documents the filters let through, sorted; "this week" from `now`, when the list came. */
export function shownDocuments(list: DriveArtifact[], f: Filters, now: number): DriveArtifact[] {
  const matches = matcher(f.query);
  return list
    .filter(
      (a) =>
        (f.archived || !a.archived) &&
        (!f.recent || now - Date.parse(a.updatedAt) <= WEEK) &&
        (!f.kind || kindOf(a) === f.kind) &&
        matches(`${a.title} ${a.slug} ${a.description}`),
    )
    .sort((a, b) =>
      f.sort === "updated"
        ? b.updatedAt.localeCompare(a.updatedAt)
        : byName(a.title, b.title) * (f.sort === "za" ? -1 : 1),
    );
}

/** The folders in a place (Shared with me: the folders shared with you), unless a filter only fits documents. */
export function shownFolders(
  list: DriveFolder[],
  place: { folderId: string | null; sharedWithMe: boolean },
  f: Filters,
): DriveFolder[] {
  if (f.archived || f.recent || f.kind) return [];
  const matches = matcher(f.query);
  return list
    .filter((x) =>
      place.sharedWithMe
        ? x.kind === "folder" && topOf(list, x).id === x.id
        : x.parentId === place.folderId,
    )
    .filter((x) => matches(x.name))
    .sort((a, b) => byName(a.name, b.name) * (f.sort === "za" ? -1 : 1));
}

export function folderAt(list: DriveFolder[], location: string): DriveFolder | null {
  return (
    list.find((folder) => folder.id === location) ??
    list.find((folder) => folder.kind === "personal") ??
    list.find((folder) => folder.parentId === null) ??
    null
  );
}

export function trailTo(list: DriveFolder[], folder: DriveFolder): DriveFolder[] {
  const byId = new Map(list.map((f) => [f.id, f]));
  const trail = [folder];
  while (trail.length < 50) {
    const parent = byId.get(trail[0]!.parentId ?? "");
    if (!parent) break;
    trail.unshift(parent);
  }
  return trail;
}

export function topOf(list: DriveFolder[], folder: DriveFolder): DriveFolder {
  const byId = new Map(list.map((f) => [f.id, f]));
  let current = folder;
  for (let i = 0; current.parentId && byId.has(current.parentId) && i < 50; i++)
    current = byId.get(current.parentId)!;
  return current;
}

export function folderPath(list: DriveFolder[], folder: DriveFolder): string {
  const byId = new Map(list.map((f) => [f.id, f]));
  const names: string[] = [];
  let current: DriveFolder | undefined = folder;
  for (let i = 0; current && i < 50; i++) {
    names.unshift(current.parentId ? current.name : driveLabel(current));
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return names.join(" › ");
}

export const folderTitle = (folder: DriveFolder) =>
  folder.parentId ? folder.name : driveLabel(folder);

/** What you may do to a document, and where its owner may move it (folders they own). */
export function documentAccess(a: DriveArtifact, folders: DriveFolder[]) {
  const canEdit = a.role !== "viewer" && a.role !== null;
  const owner = a.role === "owner";
  const destinations = owner
    ? folders
        .filter((f) => f.role === "owner" && f.id !== a.folderId)
        .map((f) => ({ folder: f, path: folderPath(folders, f) }))
        .sort((x, y) => x.path.localeCompare(y.path))
    : [];
  return { canEdit, owner, destinations };
}

/** What a folder lets you do: add to it, share it (a drive's members), rename, move or delete it. */
export function folderAccess(folder: DriveFolder) {
  return {
    writable: folder.role !== "viewer",
    // My Drive is yours alone: its folders and documents are shared instead.
    shareable: folder.kind !== "personal",
    renamable: folder.role !== "viewer" && folder.kind === "folder",
    own: folder.role === "owner" && folder.kind === "folder",
  };
}

/** The folders `folder` can move into: ones you own in its drive, outside it. */
export function folderDestinations(list: DriveFolder[], folder: DriveFolder) {
  const inside = (f: DriveFolder): boolean => {
    for (let c: DriveFolder | undefined = f, i = 0; c && i < 50; i++) {
      if (c.id === folder.id) return true;
      c = c.parentId ? list.find((x) => x.id === c!.parentId) : undefined;
    }
    return false;
  };
  const drive = topOf(list, folder).id;
  return list
    .filter(
      (f) =>
        f.role === "owner" && f.id !== folder.parentId && !inside(f) && topOf(list, f).id === drive,
    )
    .map((f) => ({ id: f.id, path: folderPath(list, f) }))
    .sort((x, y) => x.path.localeCompare(y.path));
}

export const agentPrompt = (a: DriveArtifact) =>
  `Edit my Otter Drive document at ${a.url}. Read the current version first and publish a new immutable version with the Otter Drive CLI.`;

export function when(iso: string): string {
  const days = (Date.now() - Date.parse(iso)) / 86_400_000;
  if (days < 1 / 24) return "Just now";
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  if (days < 1) return rtf.format(-Math.round(days * 24), "hour");
  if (days < 7) return rtf.format(-Math.round(days), "day");
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: days > 300 ? "numeric" : undefined,
  });
}

const URL_FRESH = 4 * 60_000;

/**
 * A version's preview, the current one's by its number too, so a new version isn't drawn from
 * the last one's. Text and tables are kept, and on the iPhone images and PDFs (a `file:` URL).
 * Drive's URL for the rest is good for minutes, enough to open it: reused until a minute before
 * it lapses, else fetched again on opening.
 */
export const previewQuery = (id: string, folderId: string | undefined, version: number | null) =>
  ({
    queryKey: ["otter-drive", "preview", id, version],
    queryFn: () => driveApi.preview(id, folderId, version ?? undefined),
    retry: false,
    staleTime: ({
      state: { data, dataUpdatedAt },
    }: {
      state: { data?: DrivePreview; dataUpdatedAt: number };
    }) =>
      !data || !("url" in data) || data.url.startsWith("file:")
        ? Infinity
        : data.expiresAt
          ? Math.max(0, Date.parse(data.expiresAt) - 60_000 - dataUpdatedAt)
          : URL_FRESH,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  }) as const;

/** Where the iPhone's player streams a version of a video from: Drive's session in it lasts days. */
export const streamQuery = (id: string, folderId: string | undefined, version: number | null) =>
  ({
    queryKey: ["otter-drive", "stream", id, version],
    queryFn: () => driveApi.stream(id, folderId, version ?? undefined),
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  }) as const;

/** A document as a list already has it, to show while it's fetched. */
export function listed(qc: QueryClient, id: string): DriveArtifact | undefined {
  for (const [, list] of qc.getQueriesData<DriveArtifact[]>({
    queryKey: ["otter-drive", "artifacts"],
  })) {
    const found = list?.find((a) => a.id === id);
    if (found) return found;
  }
  return undefined;
}

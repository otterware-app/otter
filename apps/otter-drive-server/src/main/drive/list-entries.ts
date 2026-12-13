import type { Artifact, Folder, Person, SharedItem } from "@otter/contracts/drive";
import { inView, matchesDocument, visibleDocuments, type DriveSearch } from "./documents";

/** Who shared something with you, and when (Shared with me's rows). */
export interface SharedBy {
  person: Person | null;
  at: string;
}

/** A row of the list: a folder, which opens in the list, or a document. */
export type ListEntry =
  | { type: "folder"; folder: Folder; sharedBy?: SharedBy | undefined }
  | {
      type: "document";
      artifact: Artifact;
      /** The folder in its link. */
      folderSlug: string;
      /**
       * The folder its API calls go through; undefined for a document
       * shared on its own, which is addressed by its id.
       */
      folderId: string | undefined;
      sharedBy?: SharedBy | undefined;
    };

export type DocumentEntry = Extract<ListEntry, { type: "document" }>;

function byName(search: DriveSearch, left: string, right: string) {
  return search.sort === "za" ? right.localeCompare(left) : left.localeCompare(right);
}

export function folderEntries(
  folder: Folder | null,
  folders: Folder[],
  documents: Artifact[],
  search: DriveSearch,
) {
  if (!folder) return { entries: [], totalInView: 0 };
  const needle = search.q?.trim().toLowerCase() ?? "";
  const view = search.view ?? "all";
  const subfolders =
    view === "all" && !search.kind
      ? folders
          .filter((item) => item.parentId === folder.id && item.name.toLowerCase().includes(needle))
          .sort((left, right) => byName(search, left.name, right.name))
      : [];
  const now = Date.now();
  const entries: ListEntry[] = [
    ...subfolders.map((item): ListEntry => ({ type: "folder", folder: item })),
    ...visibleDocuments(documents, search, now).map((artifact): DocumentEntry => ({
      type: "document",
      artifact,
      folderSlug: folder.slug,
      folderId: folder.id,
    })),
  ];
  return {
    entries,
    totalInView:
      documents.filter((artifact) => inView(artifact, view, now)).length + subfolders.length,
  };
}

export function sharedEntries(folders: Folder[], listed: SharedItem[], search: DriveSearch) {
  const needle = search.q?.trim().toLowerCase() ?? "";
  const reachable = new Set(folders.map((folder) => folder.id));
  const entries = listed.flatMap((item): (ListEntry & { sharedBy: SharedBy })[] => {
    const sharedBy = { person: item.sharedBy, at: item.sharedAt };
    if (item.type === "folder") {
      if (!item.folder || search.kind || !item.folder.name.toLowerCase().includes(needle))
        return [];
      return [{ type: "folder", folder: item.folder, sharedBy }];
    }
    const { artifact, folderSlug } = item;
    if (!artifact || !matchesDocument(artifact, search.kind, needle)) return [];
    return [
      {
        type: "document",
        artifact,
        folderSlug,
        // Without access to the folder, the API needs the document id alone.
        folderId: reachable.has(artifact.folderId) ? artifact.folderId : undefined,
        sharedBy,
      },
    ];
  });
  const name = (entry: ListEntry) =>
    entry.type === "folder" ? entry.folder.name : entry.artifact.title;
  entries.sort((left, right) => {
    if (left.type !== right.type) return left.type === "folder" ? -1 : 1;
    if (search.sort === "az" || search.sort === "za")
      return byName(search, name(left), name(right));
    return right.sharedBy.at.localeCompare(left.sharedBy.at);
  });
  return { entries, totalInView: listed.length };
}

export function nextDocument(
  documents: DocumentEntry[],
  selectedSlug: string | null,
  delta: 1 | -1,
) {
  const index = documents.findIndex((entry) => entry.artifact.slug === selectedSlug);
  const next = index < 0 ? (delta > 0 ? 0 : documents.length - 1) : index + delta;
  const entry = documents[next];
  if (!entry || entry.artifact.slug === selectedSlug) return null;
  return { entry, replace: index >= 0 };
}

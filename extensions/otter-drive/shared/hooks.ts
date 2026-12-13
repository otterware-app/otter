import { extensionQueries } from "@otter/client/extension-queries";
import { useQuery, useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { useMemo } from "react";

import { SHARED, driveApi, type DriveArtifact, type DriveFolder } from "./api";
import { shownDocuments, shownFolders, topOf, type Filters } from "./documents";

export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const queries = extensionQueries({
  key: "otter-drive",
  account: "otterDrive:account",
  changed: "otterDrive:changed",
  refresh: (client) => refresh(client),
});

export const captureDriveSession = queries.capture;

/** Drive is the Otter account's: signing out of it, or into another, starts Drive over. */
export function useDriveStatus() {
  queries.useEvents();
  return useQuery({ queryKey: ["otter-drive", "status"], queryFn: driveApi.status });
}

const refresh = (qc: QueryClient) =>
  Promise.all(
    ["artifacts", "artifact", "versions", "folders", "drives"].map((key) =>
      qc.invalidateQueries({ queryKey: ["otter-drive", key] }),
    ),
  );

export function useRefresh() {
  const qc = useQueryClient();
  return () => refresh(qc);
}

export function useSaved(
  queryKey: QueryKey,
  enabled: boolean,
  what: "folders" | "artifacts" | "shared",
  folderId?: string,
) {
  queries.useSaved(queryKey, enabled, () => driveApi.saved(what, folderId));
}

export function useFolders(enabled: boolean) {
  useSaved(["otter-drive", "folders"], enabled, "folders");
  return useQuery({
    queryKey: ["otter-drive", "folders"],
    queryFn: driveApi.folders,
    enabled,
    retry: false,
    staleTime: 60_000,
  });
}

export function useDrives(enabled: boolean) {
  return useQuery({
    queryKey: ["otter-drive", "drives"],
    queryFn: driveApi.drives,
    enabled,
    retry: false,
    staleTime: 60_000,
  });
}

export type Place = {
  folder: DriveFolder | null;
  trail: DriveFolder[];
  drive: DriveFolder | null;
  drives: DriveFolder[];
  sharedWithMe: boolean;
  writable: boolean;
  subfolders: DriveFolder[];
  documents: DriveArtifact[];
  loading: boolean;
  error: unknown;
};

/** A folder, a drive (its top) or Shared with me (`SHARED`), and what the filters show of it. */
export function usePlace(location: string, f: Filters): Place {
  const status = useDriveStatus();
  const connected = status.data?.connected === true;
  const sharedOn = !(status.data?.hidden ?? []).includes(SHARED);
  const folders = useFolders(connected);
  const list = useMemo(() => (connected ? (folders.data ?? []) : []), [connected, folders.data]);

  const sharedWithMe = location === SHARED && sharedOn;
  const folder = sharedWithMe
    ? null
    : (list.find((x) => x.id === location) ??
      list.find((x) => x.kind === "personal") ??
      list.find((x) => x.parentId === null) ??
      null);
  const drive = folder ? topOf(list, folder) : null;
  const drives = list.filter((x) => x.parentId === null && x.kind !== "folder");

  const documentsKey = ["otter-drive", "artifacts", sharedWithMe ? SHARED : folder?.id, f.archived];
  useSaved(
    documentsKey,
    connected && (sharedWithMe || folder !== null) && !f.archived,
    sharedWithMe ? "shared" : "artifacts",
    folder?.id,
  );
  const documents = useQuery({
    queryKey: documentsKey,
    queryFn: () => (sharedWithMe ? driveApi.shared() : driveApi.artifacts(folder!.id, f.archived)),
    enabled: connected && (sharedWithMe || folder !== null),
    retry: false,
    staleTime: 60_000,
  });

  const trail: DriveFolder[] = [];
  for (let c = folder, i = 0; c && i < 50; i++) {
    trail.unshift(c);
    c = c.parentId ? (list.find((x) => x.id === c!.parentId) ?? null) : null;
  }

  // Filtered and sorted once per list and filter, not on every render (a keystroke elsewhere).
  const shown = useMemo(
    () => shownDocuments(connected ? (documents.data ?? []) : [], f, documents.dataUpdatedAt),
    [connected, documents.data, documents.dataUpdatedAt, f],
  );
  const subfolders = useMemo(
    () => shownFolders(list, { folderId: folder?.id ?? null, sharedWithMe }, f),
    [list, folder?.id, sharedWithMe, f],
  );

  return {
    folder,
    trail,
    drive,
    drives,
    sharedWithMe,
    writable: folder !== null && folder.role !== "viewer",
    subfolders,
    documents: shown,
    loading: folders.isPending || (documents.isPending && documents.fetchStatus !== "idle"),
    error: (folders.data ? null : folders.error) ?? (documents.data ? null : documents.error),
  };
}

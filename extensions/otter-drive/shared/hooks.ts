import { extensionQueries } from "@otter/client/extension-queries";
import { useQuery, useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { useMemo } from "react";

import { SHARED, driveApi, type DriveArtifact, type DriveFolder } from "./api";
import { folderAt, shownDocuments, shownFolders, topOf, trailTo, type Filters } from "./documents";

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

function useFolderList(connected: boolean) {
  const folders = useFolders(connected);
  const list = useMemo(() => (connected ? (folders.data ?? []) : []), [connected, folders.data]);
  return { list, loading: folders.isPending, error: folders.data ? null : folders.error };
}

function useDocumentList(
  connected: boolean,
  sharedWithMe: boolean,
  folderId: string | undefined,
  archived: boolean,
) {
  const queryKey = ["otter-drive", "artifacts", sharedWithMe ? SHARED : folderId, archived];
  const enabled = connected && (sharedWithMe || folderId !== undefined);
  useSaved(queryKey, enabled && !archived, sharedWithMe ? "shared" : "artifacts", folderId);
  const documents = useQuery({
    queryKey,
    queryFn: () => (sharedWithMe ? driveApi.shared() : driveApi.artifacts(folderId!, archived)),
    enabled,
    retry: false,
    staleTime: 60_000,
  });
  return {
    data: documents.data,
    dataUpdatedAt: documents.dataUpdatedAt,
    loading: documents.isPending && documents.fetchStatus !== "idle",
    error: documents.data ? null : documents.error,
  };
}

/** A folder, a drive (its top) or Shared with me (`SHARED`), and what the filters show of it. */
export function usePlace(location: string, f: Filters): Place {
  const status = useDriveStatus();
  const connected = status.data?.connected === true;
  const folders = useFolderList(connected);
  const { list } = folders;

  const sharedWithMe = location === SHARED && !status.data?.hidden?.includes(SHARED);
  const folder = sharedWithMe ? null : folderAt(list, location);
  const documents = useDocumentList(connected, sharedWithMe, folder?.id, f.archived);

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
    trail: folder ? trailTo(list, folder) : [],
    drive: folder ? topOf(list, folder) : null,
    drives: list.filter((x) => x.parentId === null && x.kind !== "folder"),
    sharedWithMe,
    writable: folder !== null && folder.role !== "viewer",
    subfolders,
    documents: shown,
    loading: folders.loading || documents.loading,
    error: folders.error ?? documents.error,
  };
}

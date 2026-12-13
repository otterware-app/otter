import { useEffect, useRef } from "react";
import type { DriveSearch } from "./drive/documents";
import { driveForFolder, useFolders } from "./folders";

export type Place =
  | { kind: "home" }
  | { kind: "document"; folderSlug: string; slug: string }
  | { kind: "settings"; pane: string };

export type ChangeSearch = (update: Partial<DriveSearch>, replace?: boolean) => void;

export function useDriveSelection(place: Place, search: DriveSearch, onSearchChange: ChangeSearch) {
  const { activeFolder, loaded, folders, selectFolder } = useFolders();
  const routeFolder =
    place.kind === "document"
      ? (folders.find((folder) => folder.slug === place.folderSlug) ?? null)
      : null;
  // A document shared on its own lives in a folder you can't open: the list
  // shows what's shared with you instead.
  const sharedView =
    search.view === "shared" || (place.kind === "document" && loaded && !routeFolder);
  const folder = sharedView ? null : place.kind === "document" ? routeFolder : activeFolder;

  // The open folder follows the URL (links, Back), and the URL names the
  // open folder once it's known.
  useEffect(() => {
    if (!loaded || place.kind !== "home" || search.view === "shared") return;
    if (search.folder && search.folder !== activeFolder?.id) {
      if (folders.some((item) => item.id === search.folder)) void selectFolder(search.folder);
    } else if (!search.folder && activeFolder) onSearchChange({ folder: activeFolder.id }, true);
  }, [
    loaded,
    place.kind,
    search.view,
    search.folder,
    activeFolder,
    folders,
    selectFolder,
    onSearchChange,
  ]);

  // A document opened from another folder (a link, the palette) makes that
  // folder the open one, so closing it, uploads and Settings follow it.
  const selecting = useRef<string | null>(null);
  useEffect(() => {
    if (!routeFolder || !activeFolder || routeFolder.id === activeFolder.id) return;
    if (search.view === "shared") return;
    if (selecting.current === routeFolder.id) return;
    selecting.current = routeFolder.id;
    // A failure keeps the mark, so it isn't retried on every render.
    void selectFolder(routeFolder.id).then(
      () => {
        selecting.current = null;
      },
      () => undefined,
    );
  }, [routeFolder, activeFolder, selectFolder, search.view]);

  const drive = driveForFolder(folders, folder);
  const parentFolder = folder?.parentId
    ? (folders.find((item) => item.id === folder.parentId) ?? null)
    : null;

  return {
    folders,
    loaded,
    selectFolder,
    folder,
    sharedView,
    drive,
    parentFolder,
    drives: folders.filter((item) => !item.parentId),
    inSharedFolder: Boolean(drive?.parentId),
  };
}

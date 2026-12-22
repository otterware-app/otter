import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { DriveContext, type DriveContextValue } from "./drive-context";
import { CommandPalette } from "./drive/command-palette";
import { DeleteDocumentDialogHost } from "./drive/delete-dialog";
import { DocumentList } from "./drive/document-list";
import { requestOpenSearch } from "./drive/list-heading";
import { useDocumentActions, useDocuments, type DriveSearch } from "./drive/documents";
import { DropOverlay, useDropUpload } from "./drive/drop-upload";
import { FolderDialogsHost } from "./drive/folder-dialogs";
import { NewFolderDialog, NewFolderDialogHost } from "./drive/new-folder-dialog";
import { FolderRail } from "./drive/folder-rail";
import { ShareDialogHost } from "./drive/share-dialog";
import { UploadDialogHost, requestUpload } from "./drive/upload-dialog";
import { useCommandHandlers } from "./keybindings/dispatch";
import { PaneResizer, useStoredWidth } from "./panes";
import { SettingsNav } from "./settings/settings-nav";
import { useFolderRole } from "./folder-role";
import { SidebarControl } from "./top-bar";
import { useSharedWithMe } from "./folders";
import { useDriveLayout, type DriveLayout } from "./use-drive-layout";
import { useDriveNavigation } from "./use-drive-navigation";
import { useDriveSelection, type ChangeSearch, type Place } from "./use-drive-selection";

export { useDrive } from "./drive-context";
export type { Place } from "./use-drive-selection";

/** Settings' sections sit in the panel, heading and all, between the
    frame's tone and the canvas, with a faint divider before the pane. */
const PANE_SIDEBAR =
  "min-h-0 overflow-hidden relative text-sidebar-foreground before:pointer-events-none before:absolute before:inset-y-0 before:left-px before:right-0 before:-z-10 before:rounded-l-[calc(var(--radius-xl)-1px)] before:bg-(--sidebar-panel-surface) after:pointer-events-none after:absolute after:bottom-0 after:right-0 after:top-0 after:w-px after:bg-border/70";
/** A faint full-height divider on the list's right, through the title band. */
const PANE_LIST =
  "min-h-0 overflow-hidden relative after:pointer-events-none after:absolute after:bottom-0 after:right-0 after:top-0 after:w-px after:bg-border/70";
/** Clips a collapsible pane while its width animates open or closed. */
const PANE_FRAME = "flex min-h-0 shrink-0 overflow-hidden";

function useDriveCommands(
  layout: DriveLayout,
  navigation: ReturnType<typeof useDriveNavigation>,
  { folder, drives }: ReturnType<typeof useDriveSelection>,
  togglePalette: () => void,
) {
  const { goHome, goUp, openFolder } = navigation;

  const revealList = () => {
    if (layout.showList) return;
    if (layout.settingsOpen || layout.narrow) goHome();
    else layout.showListBesideViewer();
  };

  useCommandHandlers({
    "commandPalette.toggle": togglePalette,
    "sidebar.toggle": layout.toggleSidebar,
    "search.focus": () => {
      revealList();
      layout.closeDrawer();
      requestOpenSearch();
    },
    "document.upload": () => {
      if (!folder || folder.role === "viewer") return false;
      requestUpload();
    },
    "document.close": () => {
      if (!layout.documentOpen) return false;
      goHome();
    },
    "folder.up": () => {
      if (!goUp || !layout.showList) return false;
      goUp();
    },
    ...Object.fromEntries(
      drives.slice(0, 9).map((item, index) => [`folder.jump.${index + 1}`, () => openFolder(item)]),
    ),
  });
}

function SidebarPane({ shown, children }: { shown: boolean; children: ReactNode }) {
  const { width, start, paneRef, frameRef } = useStoredWidth(
    "otterdrive:sidebar-width",
    244,
    200,
    360,
  );
  return (
    <>
      <div
        style={{ width: shown ? width : 0 }}
        ref={frameRef}
        className={cn(PANE_FRAME, !shown && "pointer-events-none")}
        inert={!shown}
      >
        <div
          ref={paneRef}
          style={{ width }}
          className={cn(PANE_SIDEBAR, "flex shrink-0 flex-col")}
          data-app-sidebar=""
        >
          {children}
        </div>
      </div>
      {shown ? <PaneResizer label="Resize sidebar" onPointerDown={start} /> : null}
    </>
  );
}

function ListPane({
  narrow,
  storedWidth: { width, start, paneRef },
  children,
}: {
  narrow: boolean;
  storedWidth: DriveLayout["listWidth"];
  children: ReactNode;
}) {
  return (
    <>
      <div
        ref={paneRef}
        style={narrow ? undefined : { width }}
        className={cn(PANE_LIST, narrow ? "min-w-0 flex-1" : "shrink-0")}
      >
        {children}
      </div>
      {narrow ? null : <PaneResizer label="Resize list" onPointerDown={start} />}
    </>
  );
}

function useDriveLists(
  { folder, folders, loaded, sharedView }: ReturnType<typeof useDriveSelection>,
  view: DriveSearch["view"],
) {
  const shared = useSharedWithMe();
  useFolderRole(folder?.id, Boolean(folder));
  const active = useDocuments(folder?.id, "active");
  const listed = useDocuments(folder?.id, view === "archived" ? "archived" : "active");
  const noFolder = loaded && folders.length === 0;
  const folderLoading = !noFolder && (!folder || listed.loading);
  return {
    noFolder,
    shared,
    active,
    documents: listed.documents,
    loading: sharedView ? shared.loading : folderLoading,
    error: sharedView ? shared.error : listed.error,
  };
}

export function DriveHome({
  place,
  search,
  onSearchChange,
  children,
}: {
  place: Place;
  search: DriveSearch;
  /** Changes the list's URL state (typing replaces, clicks push). */
  onSearchChange: ChangeSearch;
  children: ReactNode;
}) {
  const layout = useDriveLayout(place);
  const { narrow, settingsOpen, showList, settingsInDrawer, closeDrawer } = layout;
  const selection = useDriveSelection(place, search, onSearchChange);
  const { folders, loaded, folder, sharedView, drive, drives, inSharedFolder } = selection;
  const lists = useDriveLists(selection, search.view);
  const { put, removed } = useDocumentActions(folder?.id);
  const navigation = useDriveNavigation(selection, search.view, layout);
  const { goHome, openFolder, openShared } = navigation;
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  useDriveCommands(layout, navigation, selection, () => setPaletteOpen((open) => !open));
  const drop = useDropUpload(folder, put);
  const selectedSlug = place.kind === "document" ? place.slug : null;

  const context: DriveContextValue = {
    folder,
    folders,
    foldersLoaded: loaded,
    noFolder: lists.noFolder,
    documents: lists.active.documents,
    documentsLoading: lists.active.loading,
    sharedView,
    sharedItems: lists.shared.items,
    sharedListed: lists.shared.listed,
    sharedLoading: lists.shared.loading,
    openFolder,
    openShared,
    narrow,
    expanded: layout.viewerExpanded,
    toggleExpanded: layout.toggleExpanded,
    mainIsLeftmost: !layout.showSidebar && !showList,
  };

  const settingsNav =
    place.kind === "settings" ? (
      <SettingsNav
        pane={place.pane}
        onSelect={(pane) => {
          closeDrawer();
          void navigation.openSettings(pane);
        }}
        onBack={() => goHome()}
      />
    ) : null;

  return (
    <DriveContext value={context}>
      <div
        className="surface-grain flex h-dvh bg-sidebar-surface text-foreground"
        {...drop.handlers}
      >
        <FolderRail
          folders={drives}
          currentFolderId={drive?.id ?? null}
          settingsOpen={settingsOpen}
          sharedOpen={sharedView || inSharedFolder}
          reserveTop={settingsInDrawer}
          onSelectFolder={openFolder}
          onOpenSettings={navigation.openDriveSettings}
          onOpenShared={openShared}
        />
        <div className="relative isolate flex min-w-0 flex-1">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-y-0 right-0 left-0 -z-10 rounded-l-xl border-l border-(--panel-edge) bg-canvas"
          />
          <SidebarPane shown={layout.showSidebar}>{narrow ? null : settingsNav}</SidebarPane>
          {showList ? (
            <ListPane narrow={narrow} storedWidth={layout.listWidth}>
              <DocumentList
                folderDocuments={lists.documents}
                loading={lists.loading}
                error={lists.error}
                search={search}
                selectedSlug={selectedSlug}
                goUp={navigation.goUp}
                onNewFolder={() => setNewFolderOpen(true)}
                onSearchChange={onSearchChange}
              />
            </ListPane>
          ) : null}
          {layout.showMain ? (
            <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{children}</main>
          ) : null}
          {layout.drawerOpen ? (
            <>
              <div
                aria-hidden
                className="dialog-backdrop absolute inset-0 z-40"
                onPointerDown={closeDrawer}
              />
              <div
                data-app-sidebar=""
                className="absolute inset-y-0 left-0 z-50 flex w-[min(18rem,85vw)] flex-col rounded-r-xl bg-sidebar-surface shadow-[0_24px_64px_-24px_rgb(0_0_0/65%)] animate-[dialog-fade-in_140ms_ease-out]"
              >
                {settingsNav}
              </div>
            </>
          ) : null}
          {drop.dragging ? <DropOverlay folder={folder} /> : null}
        </div>
      </div>

      {settingsInDrawer ? (
        <SidebarControl sidebarOpen={layout.drawerOpen} onToggleSidebar={layout.toggleSidebar} />
      ) : null}
      {paletteOpen ? (
        <CommandPalette
          onClose={() => setPaletteOpen(false)}
          onNewFolder={() => setNewFolderOpen(true)}
          onToggleSidebar={layout.toggleSidebar}
        />
      ) : null}
      <NewFolderDialog open={newFolderOpen} onOpenChange={setNewFolderOpen} parent={folder} />
      <NewFolderDialogHost />
      <FolderDialogsHost />
      <ShareDialogHost />
      <UploadDialogHost
        folder={folder}
        onUploaded={(uploaded) => {
          put(uploaded);
          navigation.openUploaded(uploaded);
        }}
      />
      <DeleteDocumentDialogHost
        onDeleted={(artifact, folderId) => {
          if (folderId === folder?.id) removed(artifact);
          if (selectedSlug === artifact.slug) goHome();
        }}
      />
    </DriveContext>
  );
}

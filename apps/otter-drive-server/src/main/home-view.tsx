import { useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "@/ui/toast";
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
import { PaneResizer, useIsNarrow, useStoredBoolean, useStoredWidth } from "./panes";
import { SettingsNav } from "./settings/settings-nav";
import { useFolderRole } from "./folder-role";
import { SidebarControl } from "./top-bar";
import { useSharedWithMe, type Folder } from "./folders";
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
  const navigate = useNavigate();
  const narrow = useIsNarrow();
  const {
    folders,
    loaded,
    selectFolder,
    folder,
    sharedView,
    drive,
    parentFolder,
    drives,
    inSharedFolder,
  } = useDriveSelection(place, search, onSearchChange);
  const shared = useSharedWithMe();
  useFolderRole(folder?.id, Boolean(folder));
  const status = search.view === "archived" ? "archived" : "active";
  const active = useDocuments(folder?.id, "active");
  // The list's own source: the same query as `active` unless it's Archived.
  const listSource = useDocuments(folder?.id, status);
  const { put, removed } = useDocumentActions(folder?.id);

  // Layout: Settings' sections (a drawer on phones), the list, and the
  // viewer at full width.
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [expanded, setExpanded] = useStoredBoolean("otterdrive:viewer-expanded", false);
  const {
    width: sidebarWidth,
    start: startSidebarResize,
    paneRef: sidebarRef,
    frameRef: sidebarFrameRef,
  } = useStoredWidth("otterdrive:sidebar-width", 244, 200, 360);
  const {
    width: listWidth,
    start: startListResize,
    paneRef: listRef,
  } = useStoredWidth("otterdrive:list-width", 360, 280, 560);
  const settingsOpen = place.kind === "settings";
  const documentOpen = place.kind === "document";
  const viewerExpanded = documentOpen && expanded && !narrow;
  // Settings' sections always show beside the pane; on a phone, a drawer.
  const showSidebar = settingsOpen && !narrow;
  const showList = !settingsOpen && !viewerExpanded && (!narrow || !documentOpen);
  const showMain = !narrow || documentOpen || settingsOpen;
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- Leaving the phone layout closes its drawer.
    if (!narrow) setDrawerOpen(false);
  }, [narrow]);

  // ⌘B: with a document open, the list; on a phone in Settings, its drawer.
  const toggleSidebar = () => {
    if (settingsOpen && narrow) setDrawerOpen((open) => !open);
    else if (documentOpen && !narrow) setExpanded((current) => !current);
    else return false;
  };

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);

  const goHome = (update: Partial<DriveSearch> = {}) =>
    void navigate({
      to: "/home",
      search: (current) => ({
        folder: current.folder,
        q: current.q,
        sort: current.sort,
        view: current.view,
        kind: current.kind,
        ...update,
      }),
    });

  const openFolder = (next: Folder) => {
    setDrawerOpen(false);
    void selectFolder(next.id).catch((reason: unknown) =>
      toast.error("Could not open the folder", {
        description: reason instanceof Error ? reason.message : String(reason),
      }),
    );
    // Leave an open document: its folder would otherwise stay the open one.
    goHome({ folder: next.id, view: undefined, kind: undefined, q: undefined });
  };

  const openShared = () => {
    setDrawerOpen(false);
    goHome({ folder: undefined, view: "shared", kind: undefined, q: undefined });
  };

  const focusSearch = () => {
    if (!showList) {
      if (settingsOpen || narrow) goHome();
      else setExpanded(false);
    }
    setDrawerOpen(false);
    requestOpenSearch();
  };

  const view = search.view ?? "all";
  const goUp =
    sharedView || !folder || view !== "all"
      ? null
      : parentFolder
        ? () => openFolder(parentFolder)
        : inSharedFolder
          ? openShared
          : null;

  useCommandHandlers({
    "commandPalette.toggle": () => setPaletteOpen((open) => !open),
    "sidebar.toggle": toggleSidebar,
    "search.focus": () => focusSearch(),
    "document.upload": () => {
      if (!folder || folder.role === "viewer") return false;
      requestUpload();
    },
    "document.close": () => {
      if (!documentOpen) return false;
      goHome();
    },
    "folder.up": () => {
      if (!goUp || !showList) return false;
      goUp();
    },
    ...Object.fromEntries(
      drives.slice(0, 9).map((item, index) => [`folder.jump.${index + 1}`, () => openFolder(item)]),
    ),
  });

  const drop = useDropUpload(folder, put);

  const context: DriveContextValue = {
    folder,
    folders,
    foldersLoaded: loaded,
    noFolder: loaded && folders.length === 0,
    documents: active.documents,
    documentsLoading: active.loading,
    sharedView,
    sharedItems: shared.items,
    sharedListed: shared.listed,
    sharedLoading: shared.loading,
    openFolder,
    openShared,
    narrow,
    expanded: viewerExpanded,
    toggleExpanded: () => setExpanded((current) => !current),
    mainIsLeftmost: !showSidebar && !showList,
  };

  const sidebarContent = settingsOpen ? (
    <SettingsNav
      pane={place.pane}
      onSelect={(pane) => {
        setDrawerOpen(false);
        void navigate({ to: "/settings/$pane", params: { pane } });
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
          reserveTop={settingsOpen && narrow}
          onSelectFolder={openFolder}
          onOpenSettings={(drive) =>
            void selectFolder(drive.id).then(() =>
              navigate({ to: "/settings/$pane", params: { pane: "drive" } }),
            )
          }
          onOpenShared={openShared}
        />
        {/* A browser tab has no window to frame (Otter Mail on the web): the
            content panel fills the page beside the rail, title bands and
            all, rounded only against the rail. */}
        <div className="relative isolate flex min-w-0 flex-1">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-y-0 right-0 left-0 -z-10 rounded-l-xl border-l border-(--panel-edge) bg-canvas"
          />
          <div
            style={{ width: showSidebar ? sidebarWidth : 0 }}
            ref={sidebarFrameRef}
            className={cn(PANE_FRAME, !showSidebar && "pointer-events-none")}
            inert={!showSidebar}
          >
            <div
              ref={sidebarRef}
              style={{ width: sidebarWidth }}
              className={cn(PANE_SIDEBAR, "flex shrink-0 flex-col")}
              data-app-sidebar=""
            >
              {narrow ? null : sidebarContent}
            </div>
          </div>
          {showSidebar ? (
            <PaneResizer label="Resize sidebar" onPointerDown={startSidebarResize} />
          ) : null}
          {showList ? (
            <>
              <div
                ref={listRef}
                style={narrow ? undefined : { width: listWidth }}
                className={cn(PANE_LIST, narrow ? "min-w-0 flex-1" : "shrink-0")}
              >
                <DocumentList
                  folderDocuments={listSource.documents}
                  loading={
                    sharedView
                      ? shared.loading
                      : !context.noFolder && (!folder || listSource.loading)
                  }
                  error={sharedView ? shared.error : listSource.error}
                  search={search}
                  selectedSlug={documentOpen ? place.slug : null}
                  goUp={goUp}
                  onNewFolder={() => setNewFolderOpen(true)}
                  onSearchChange={onSearchChange}
                />
              </div>
              {narrow ? null : <PaneResizer label="Resize list" onPointerDown={startListResize} />}
            </>
          ) : null}
          {showMain ? (
            <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{children}</main>
          ) : null}

          {narrow && drawerOpen ? (
            <>
              <div
                aria-hidden
                className="dialog-backdrop absolute inset-0 z-40"
                onPointerDown={() => setDrawerOpen(false)}
              />
              <div
                data-app-sidebar=""
                className="absolute inset-y-0 left-0 z-50 flex w-[min(18rem,85vw)] flex-col rounded-r-xl bg-sidebar-surface shadow-[0_24px_64px_-24px_rgb(0_0_0/65%)] animate-[dialog-fade-in_140ms_ease-out]"
              >
                {sidebarContent}
              </div>
            </>
          ) : null}
          {drop.dragging ? <DropOverlay folder={folder} /> : null}
        </div>
      </div>

      {settingsOpen && narrow ? (
        <SidebarControl sidebarOpen={drawerOpen} onToggleSidebar={toggleSidebar} />
      ) : null}
      {paletteOpen ? (
        <CommandPalette
          onClose={() => setPaletteOpen(false)}
          onNewFolder={() => setNewFolderOpen(true)}
          onToggleSidebar={toggleSidebar}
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
          if (folder)
            void navigate({
              to: "/$folderSlug/a/$slug",
              params: { folderSlug: folder.slug, slug: uploaded.slug },
            });
        }}
      />
      <DeleteDocumentDialogHost
        onDeleted={(artifact, folderId) => {
          if (folderId === folder?.id) removed(artifact);
          if (documentOpen && place.slug === artifact.slug) goHome();
        }}
      />
    </DriveContext>
  );
}

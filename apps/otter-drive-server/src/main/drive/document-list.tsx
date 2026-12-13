import { useMemo, useRef, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArchiveIcon,
  ArrowLeftIcon,
  FilesIcon,
  FolderPlusIcon,
  SearchXIcon,
  UploadIcon,
  UsersIcon,
} from "lucide-react";
import type { Artifact } from "@otter/contracts/drive";
import { artifactBootstrapQuery } from "#/lib/artifact-query";
import { Button, IconButton } from "@/ui/button";
import { EmptyState } from "@/ui/empty-state";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger, DropdownMenuItem } from "@/ui/menu";
import { HintTooltip } from "@/ui/tooltip";
import { cn } from "@/lib/utils";
import { useDrive } from "../drive-context";
import { shortcutLabel } from "../keybindings/commands";
import { useCommandHandlers } from "../keybindings/dispatch";
import { useStoredBoolean } from "../panes";
import { TitleBand } from "../top-bar";
import type { ChangeSearch } from "../use-drive-selection";
import { DocumentRow, FolderRow } from "./document-rows";
import type { DriveSearch } from "./documents";
import { folderEntries, nextDocument, sharedEntries, type DocumentEntry } from "./list-entries";
import { ListFilters, NewMenu, ViewOptions } from "./list-filters";
import { ListHeading } from "./list-heading";
import { requestUpload } from "./upload-dialog";

export function DocumentList({
  folderDocuments,
  loading,
  error,
  search,
  selectedSlug,
  goUp,
  onNewFolder,
  onSearchChange,
}: {
  folderDocuments: Artifact[];
  loading: boolean;
  error: string | null;
  search: DriveSearch;
  selectedSlug: string | null;
  goUp: (() => void) | null;
  onNewFolder: () => void;
  onSearchChange: ChangeSearch;
}) {
  const { folder, folders, documents: active, sharedView, sharedListed, openFolder } = useDrive();
  const canAdd = folder !== null && folder.role !== "viewer" && !sharedView;
  const { entries, totalInView } = useMemo(
    () =>
      sharedView
        ? sharedEntries(folders, sharedListed, search)
        : folderEntries(folder, folders, folderDocuments, search),
    [sharedView, sharedListed, folder, folders, folderDocuments, search],
  );
  const filterDocuments = useMemo(
    () =>
      sharedView ? sharedListed.flatMap((item) => (item.artifact ? [item.artifact] : [])) : active,
    [sharedView, sharedListed, active],
  );
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useStoredBoolean("otterdrive:list-compact", false);
  const documents = useMemo(
    () => entries.filter((entry): entry is DocumentEntry => entry.type === "document"),
    [entries],
  );

  const first = documents[0];

  const open = (entry: DocumentEntry, replace = false) => {
    void navigate({
      to: "/$folderSlug/a/$slug",
      params: { folderSlug: entry.folderSlug, slug: entry.artifact.slug },
      search: (current) => ({ ...current, sheet: undefined }),
      replace,
    });
  };

  /** J/K anywhere, ↑↓ with the list focused; a key that moves nothing passes. */
  const step = (event: KeyboardEvent, delta: 1 | -1) => {
    const inList = scrollRef.current?.contains(document.activeElement) ?? false;
    if (event.key.startsWith("Arrow") && !inList) return false;
    const next = nextDocument(documents, selectedSlug, delta);
    if (!next) return false;
    const { entry, replace } = next;
    open(entry, replace);
    const row = scrollRef.current?.querySelector<HTMLElement>(
      `[data-slug="${CSS.escape(entry.artifact.slug)}"]`,
    );
    row?.scrollIntoView({ block: "nearest" });
    // Arrowing through the list keeps the focus on the open row.
    if (inList) row?.focus({ preventScroll: true });
  };

  useCommandHandlers({
    "list.next": (event) => step(event, 1),
    "list.previous": (event) => step(event, -1),
  });

  const prefetch = (entry: DocumentEntry) =>
    void queryClient.prefetchQuery(
      artifactBootstrapQuery(
        entry.folderId,
        entry.folderId ? entry.artifact.slug : entry.artifact.id,
      ),
    );

  const newItems = (
    <>
      <DropdownMenuItem icon={<FolderPlusIcon />} onClick={onNewFolder}>
        New folder
      </DropdownMenuItem>
      <DropdownMenuItem
        icon={<UploadIcon />}
        accelerator={shortcutLabel("document.upload")}
        onClick={requestUpload}
      >
        Upload files or a folder
      </DropdownMenuItem>
    </>
  );
  const backgroundMenu = canAdd ? newItems : null;
  const showFilters = sharedView || folder !== null;

  return (
    <div className="relative flex h-full min-w-0 flex-col">
      <TitleBand>
        {goUp ? (
          <HintTooltip label="Up" hint={shortcutLabel("folder.up")} side="bottom">
            <IconButton label="Up to the folder above" className="-ms-1.5" onClick={goUp}>
              <ArrowLeftIcon className="size-4" />
            </IconButton>
          </HintTooltip>
        ) : null}
        <ListHeading
          loading={loading}
          query={search.q ?? ""}
          onQueryChange={(q) => onSearchChange({ q }, true)}
          onOpenFirst={
            first
              ? (key) => {
                  if (key === "Enter" || !selectedSlug) open(first);
                }
              : null
          }
        />
        <ViewOptions
          sort={search.sort}
          compact={compact}
          onSort={(sort) => onSearchChange({ sort })}
          onCompact={setCompact}
        />
        {sharedView ? null : <NewMenu disabled={!canAdd}>{newItems}</NewMenu>}
      </TitleBand>
      {showFilters ? (
        <ListFilters
          documents={filterDocuments}
          search={search}
          sharedView={sharedView}
          onChange={onSearchChange}
        />
      ) : null}

      <div
        ref={scrollRef}
        role="list"
        aria-label="Folders and documents"
        className={cn(
          "flex min-h-0 flex-1 flex-col overflow-y-auto pb-1 [scrollbar-gutter:stable_both-edges]",
          showFilters ? "pt-1" : "pt-[9px]",
        )}
      >
        {error ? (
          <EmptyState
            className="h-full px-6"
            icon={SearchXIcon}
            title="Couldn’t load documents"
            description={error}
          />
        ) : loading ? (
          <DocumentListSkeleton />
        ) : entries.length === 0 ? (
          <Background menu={backgroundMenu}>
            <EmptyList search={search} total={totalInView} sharedView={sharedView} />
          </Background>
        ) : (
          <>
            {entries.map((entry) =>
              entry.type === "folder" ? (
                <FolderRow
                  key={`folder:${entry.folder.id}`}
                  folder={entry.folder}
                  sharedBy={entry.sharedBy}
                  compact={compact}
                  onOpen={() => openFolder(entry.folder)}
                />
              ) : (
                <DocumentRow
                  key={entry.artifact.id}
                  entry={entry}
                  selected={entry.artifact.slug === selectedSlug}
                  compact={compact}
                  onPrefetch={() => prefetch(entry)}
                />
              ),
            )}
            {/* The space below the rows: right-click it for New folder and
              Upload. */}
            <Background menu={backgroundMenu}>
              <div aria-hidden className="min-h-16" />
            </Background>
          </>
        )}
      </div>
    </div>
  );
}

function EmptyList({
  search,
  total,
  sharedView,
}: {
  search: DriveSearch;
  total: number;
  sharedView: boolean;
}) {
  if (sharedView && !search.q && !search.kind) {
    return (
      <EmptyState
        className="h-full px-6"
        icon={UsersIcon}
        title="Nothing shared with you yet"
        description="When someone shares a folder or a document with you, it shows up here."
      />
    );
  }
  if (search.q || (search.kind && total > 0)) {
    return (
      <EmptyState
        className="h-full px-6"
        icon={SearchXIcon}
        title="No matches"
        description={
          search.q ? `Nothing here matches “${search.q}”.` : "Nothing of that kind here."
        }
      />
    );
  }
  if (search.view === "archived") {
    return (
      <EmptyState
        className="h-full px-6"
        icon={ArchiveIcon}
        title="Nothing archived"
        description="Archived documents wait here until you restore or delete them."
      />
    );
  }
  if (search.view === "recent") {
    return (
      <EmptyState
        className="h-full px-6"
        icon={FilesIcon}
        title="A quiet week"
        description="Nothing changed in the last seven days."
      />
    );
  }
  // Beside the main pane (which invites the first upload), one quiet line;
  // on a phone, the list is all there is, so it invites the upload itself.
  return (
    <>
      <p className="hidden px-6 pt-4 text-center text-sm text-muted-foreground md:block">
        This folder is empty
      </p>
      <EmptyState
        className="h-full px-6 md:hidden"
        icon={FilesIcon}
        title="This folder is empty"
        description="Upload a file or a folder to start."
        actions={
          <Button variant="accent" onClick={requestUpload}>
            Upload
          </Button>
        }
      />
    </>
  );
}

/** The list's empty space, filling what's left, with its right-click menu. */
function Background({ menu, children }: { menu: ReactNode; children: ReactNode }) {
  if (!menu) return <div className="flex min-h-0 flex-1 flex-col">{children}</div>;
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div className="flex min-h-0 flex-1 flex-col" />}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-56">{menu}</ContextMenuContent>
    </ContextMenu>
  );
}

export function DocumentListSkeleton() {
  return (
    <div className="flex flex-col" aria-hidden>
      {Array.from({ length: 8 }, (_, index) => (
        <div key={index} className="flex w-full items-start gap-3 px-4 py-3">
          <div className="size-9 shrink-0 animate-skeleton rounded-md bg-accent-surface" />
          <div className="flex min-w-0 flex-1 flex-col gap-2 pt-0.5">
            <div className="h-3.5 w-32 animate-skeleton rounded-full bg-secondary" />
            <div className="h-3 w-48 animate-skeleton rounded-full bg-accent-surface" />
            <div className="h-2.5 w-20 animate-skeleton rounded-full bg-accent-surface" />
          </div>
        </div>
      ))}
    </div>
  );
}

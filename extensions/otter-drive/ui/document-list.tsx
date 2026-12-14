import type { WorkspaceProps } from "@otter/otter-web/extension-kit";
import { FolderIcon, UsersIcon } from "lucide-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@otter/ui/components/context-menu";
import { cn } from "@otter/ui/lib/utils";

import type { DriveArtifact, DriveFolder } from "../shared/api";
import { KINDS, filtering, kindOf, when, type Filters } from "../shared/documents";
import { errorText, type Place } from "../shared/hooks";
import { folderActions } from "./actions";
import { ActionItems, DocumentContextMenu } from "./action-menu";
import { DocumentThumbnail, useWarmPreview } from "./document-thumbnail";

export function DocumentList({
  place,
  filters,
  item,
  go,
}: {
  place: Place;
  filters: Filters;
  item: string | null;
  go: WorkspaceProps["go"];
}) {
  if (place.error)
    return (
      <p className="px-2 py-4 text-body text-sidebar-muted-foreground">{errorText(place.error)}</p>
    );
  if (place.loading)
    return (
      <div className="flex flex-col">
        {["a", "b", "c", "d", "e", "f"].map((k) => (
          <div key={k} className="flex items-center gap-2.5 px-2 py-1.5">
            <div className="size-8 animate-pulse rounded-md bg-sidebar-row-hover" />
            <div className="flex flex-1 flex-col gap-1.5">
              <div className="h-3 w-3/4 animate-pulse rounded bg-sidebar-row-hover" />
              <div className="h-2.5 w-1/2 animate-pulse rounded bg-sidebar-row-hover" />
            </div>
          </div>
        ))}
      </div>
    );
  if (place.subfolders.length === 0 && place.documents.length === 0)
    return (
      <p className="px-2 py-4 text-body text-sidebar-muted-foreground">
        {filtering(filters)
          ? "No documents match."
          : filters.archived
            ? "Nothing archived."
            : place.sharedWithMe
              ? "Nothing's been shared with you yet."
              : "No documents yet."}
      </p>
    );
  return (
    <div className="flex flex-col">
      {place.subfolders.map((folder) => (
        <FolderRow key={folder.id} folder={folder} onOpen={() => go({ location: folder.id })} />
      ))}
      {place.documents.map((a) => (
        <DocumentRow
          key={a.id}
          artifact={a}
          folderId={place.folder?.id}
          selected={a.id === item}
          onOpen={() => go({ item: a.id })}
          onGone={() => a.id === item && go({})}
        />
      ))}
    </div>
  );
}

function FolderRow({ folder, onOpen }: { folder: DriveFolder; onOpen: () => void }) {
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <button
            type="button"
            onClick={onOpen}
            className="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-sidebar-border">
              <FolderIcon className="size-4 text-sidebar-muted-foreground" />
            </span>
            <span className="min-w-0 flex-1 truncate text-body font-medium text-sidebar-foreground">
              {folder.name}
            </span>
            {folder.shared ? (
              <UsersIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
            ) : null}
          </button>
        }
      />
      <ContextMenuContent className="min-w-56">
        <ActionItems actions={folderActions(folder, { onOpen })} menu="context" />
      </ContextMenuContent>
    </ContextMenu>
  );
}

function DocumentRow({
  artifact,
  folderId,
  selected,
  onOpen,
  onGone,
}: {
  artifact: DriveArtifact;
  folderId: string | undefined;
  selected: boolean;
  onOpen: () => void;
  onGone: () => void;
}) {
  const kind = KINDS[kindOf(artifact)];
  const warm = useWarmPreview(artifact);
  const subtitle = artifact.description || artifact.current?.entryPath || "";
  return (
    <DocumentContextMenu artifact={artifact} folderId={folderId} onGone={onGone}>
      <button
        type="button"
        onClick={onOpen}
        {...warm}
        aria-current={selected ? "page" : undefined}
        className={cn(
          "flex w-full items-start gap-2.5 rounded-xl px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
          selected ? "bg-sidebar-row-selected" : "hover:bg-sidebar-row-hover",
        )}
      >
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-md border border-sidebar-border bg-background">
          <DocumentThumbnail artifact={artifact} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col leading-snug">
          <span className="flex items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate text-body font-medium text-sidebar-foreground">
              {artifact.title}
            </span>
            <span className="shrink-0 text-2xs text-sidebar-muted-foreground tabular-nums">
              {when(artifact.updatedAt)}
            </span>
          </span>
          {subtitle ? (
            <span className="truncate text-xs text-sidebar-muted-foreground">{subtitle}</span>
          ) : null}
          <span className="flex items-center gap-1 truncate text-2xs text-sidebar-muted-foreground/80">
            {artifact.shared ? <UsersIcon className="size-3 shrink-0" /> : null}
            {[
              kind.one,
              artifact.shared ? "Shared" : null,
              artifact.versionCount > 1
                ? `v${artifact.current?.number ?? artifact.versionCount}`
                : null,
              artifact.archived ? "Archived" : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
      </button>
    </DocumentContextMenu>
  );
}

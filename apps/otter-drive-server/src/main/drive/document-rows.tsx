import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { EllipsisIcon, FolderIcon, UsersIcon } from "lucide-react";
import type { Artifact } from "@otter/contracts/drive";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/ui/menu";
import { cn } from "@/lib/utils";
import { folderLabel, type Folder } from "../folders";
import { DocumentMenuItems } from "./document-menu";
import { KIND_META, documentKind, formatListDate } from "./documents";
import { FolderMenuItems } from "./folder-menu";
import type { DocumentEntry, SharedBy } from "./list-entries";

/** A document's face in lists: its thumbnail, or its kind's icon. */
export function DocumentThumb({ artifact, className }: { artifact: Artifact; className?: string }) {
  const [failed, setFailed] = useState(false);
  const Icon = KIND_META[documentKind(artifact)].icon;
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-md border border-border/70 bg-surface-raised/70 text-icon-muted",
        className,
      )}
    >
      {artifact.thumbnailUrl && !failed ? (
        <img
          src={artifact.thumbnailUrl}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          className="size-full object-cover object-top"
          onError={() => setFailed(true)}
        />
      ) : (
        <Icon className="size-4" strokeWidth={1.75} />
      )}
    </span>
  );
}

/** "Shared by Chris", for Shared with me's rows. */
function sharedByLabel(sharedBy: SharedBy) {
  const who = sharedBy.person?.name || sharedBy.person?.email;
  return who ? `Shared by ${who}` : "Shared with you";
}

/** The row's "…" menu, where its date sits until it's hovered. */
const ROW_MENU_BUTTON =
  "absolute top-2 right-3.5 flex size-6 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-foreground/[0.07] hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-focus-ring";

function RowMenu({
  label,
  centered,
  open,
  onOpenChange,
  children,
}: {
  label: string;
  centered: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            aria-label={`Actions for ${label}`}
            className={cn(
              ROW_MENU_BUTTON,
              centered && "top-1/2 -translate-y-1/2",
              open
                ? "opacity-100"
                : "opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100",
            )}
          />
        }
      >
        <EllipsisIcon className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}

export function FolderRow({
  folder,
  sharedBy,
  compact,
  onOpen,
}: {
  folder: Folder;
  sharedBy?: SharedBy | undefined;
  compact: boolean;
  onOpen: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menu = <FolderMenuItems folder={folder} onOpen={onOpen} />;
  const details = [
    "Folder",
    folder.shared ? "Shared" : null,
    folder.role === "viewer"
      ? "Can view"
      : sharedBy && folder.role === "editor"
        ? "Can edit"
        : null,
  ].filter(Boolean);
  return (
    <div role="listitem" className="group/row relative px-1 py-px">
      <ContextMenu>
        <ContextMenuTrigger
          render={
            <button type="button" onClick={onOpen} data-folder={folder.id} draggable={false} />
          }
          className={cn(
            "group relative flex w-full items-center gap-3 overflow-hidden rounded-lg px-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
            compact ? "py-1.5" : "py-2.5",
            menuOpen ? "bg-sidebar-row-hover" : "group-hover/row:bg-sidebar-row-hover",
          )}
        >
          <span
            aria-hidden
            className={cn(
              "relative flex shrink-0 items-center justify-center rounded-md bg-accent-surface/70 text-icon-muted",
              compact ? "size-6" : "size-9",
            )}
          >
            <FolderIcon className={compact ? "size-3.5" : "size-4.5"} strokeWidth={1.75} />
            {(folder.shared || sharedBy) && !compact ? (
              <span className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full border border-canvas bg-foreground text-canvas">
                <UsersIcon className="size-2.5" strokeWidth={2.5} />
              </span>
            ) : null}
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-1.5 text-sm leading-snug font-medium text-foreground">
              <span className="truncate">{folderLabel(folder)}</span>
              {(folder.shared || sharedBy) && compact ? (
                <UsersIcon aria-label="Shared" className="size-3 shrink-0 text-muted-foreground" />
              ) : null}
            </span>
            {compact ? null : (
              <span className="truncate text-[13px] leading-snug text-muted-foreground">
                {sharedBy
                  ? `${sharedByLabel(sharedBy)} · ${formatListDate(sharedBy.at)}`
                  : details.join(" · ")}
              </span>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>{menu}</ContextMenuContent>
      </ContextMenu>
      <RowMenu label={folderLabel(folder)} centered open={menuOpen} onOpenChange={setMenuOpen}>
        {menu}
      </RowMenu>
    </div>
  );
}

function documentDetails(artifact: Artifact, sharedBy: SharedBy | undefined) {
  const version = artifact.currentVersion?.number ?? 1;
  const sharedRole = artifact.role === "viewer" ? "Can view" : "Can edit";
  return [
    KIND_META[documentKind(artifact)].one,
    version > 1 ? `v${version}` : null,
    artifact.shared && !sharedBy ? "Shared" : null,
    sharedBy ? sharedRole : null,
    artifact.archivedAt ? "Archived" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function DocumentSummary({
  artifact,
  sharedBy,
}: {
  artifact: Artifact;
  sharedBy: SharedBy | undefined;
}) {
  const summary = sharedBy ? sharedByLabel(sharedBy) : artifact.description;
  return (
    <>
      <span
        className={cn(
          "truncate text-[13px] leading-snug",
          summary ? "text-muted-foreground" : "text-muted-foreground/60",
        )}
      >
        {summary || artifact.currentVersion?.entryPath || artifact.slug}
      </span>
      <span className="flex min-w-0 items-center gap-1 truncate text-2xs text-muted-foreground/75">
        {artifact.shared && !sharedBy ? (
          <UsersIcon aria-hidden className="size-3 shrink-0" />
        ) : null}
        <span className="truncate">{documentDetails(artifact, sharedBy)}</span>
      </span>
    </>
  );
}

function rowTone(selected: boolean, menuOpen: boolean) {
  if (selected) return "bg-sidebar-row-active";
  return menuOpen ? "bg-sidebar-row-hover" : "group-hover/row:bg-sidebar-row-hover";
}

export function DocumentRow({
  entry,
  selected,
  compact,
  onPrefetch,
}: {
  entry: DocumentEntry;
  selected: boolean;
  compact: boolean;
  onPrefetch: () => void;
}) {
  const { artifact, folderSlug, folderId, sharedBy } = entry;
  const [menuOpen, setMenuOpen] = useState(false);
  const href = `/${folderSlug}/a/${artifact.slug}`;
  const menu = <DocumentMenuItems artifact={artifact} folderId={folderId} href={href} />;

  return (
    // Off-screen rows skip layout and paint; `auto` remembers each row's
    // real height once it has rendered.
    <div
      role="listitem"
      className={cn(
        "group/row relative px-1 py-px [content-visibility:auto]",
        compact ? "[contain-intrinsic-size:auto_36px]" : "[contain-intrinsic-size:auto_68px]",
      )}
    >
      <ContextMenu>
        <ContextMenuTrigger
          render={
            <Link
              to="/$folderSlug/a/$slug"
              params={{ folderSlug, slug: artifact.slug }}
              search={(current) => ({ ...current, sheet: undefined })}
              data-slug={artifact.slug}
              aria-current={selected ? "page" : undefined}
              onMouseEnter={onPrefetch}
              onFocus={onPrefetch}
              draggable={false}
            />
          }
          className={cn(
            "group relative flex w-full gap-3 overflow-hidden rounded-lg px-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
            compact ? "items-center py-1.5" : "items-start py-2.5",
            rowTone(selected, menuOpen),
          )}
        >
          <DocumentThumb
            artifact={artifact}
            className={compact ? "size-6 rounded" : "mt-0.5 size-9"}
          />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5 text-sm leading-snug font-medium text-foreground">
                <span className="truncate">{artifact.title}</span>
                {compact && artifact.shared && !sharedBy ? (
                  <UsersIcon
                    aria-label="Shared"
                    className="size-3 shrink-0 text-muted-foreground"
                  />
                ) : null}
              </span>
              <span
                className={cn(
                  "shrink-0 text-xs text-muted-foreground tabular-nums",
                  "group-focus-within/row:invisible group-hover/row:invisible",
                  menuOpen && "invisible",
                )}
              >
                {formatListDate(sharedBy?.at ?? artifact.updatedAt)}
              </span>
            </div>
            {compact ? null : <DocumentSummary artifact={artifact} sharedBy={sharedBy} />}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>{menu}</ContextMenuContent>
      </ContextMenu>
      <RowMenu label={artifact.title} centered={compact} open={menuOpen} onOpenChange={setMenuOpen}>
        {menu}
      </RowMenu>
    </div>
  );
}

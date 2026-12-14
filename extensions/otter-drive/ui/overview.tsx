import type { WorkspaceMainProps, WorkspaceProps } from "@otter/otter-web/extension-kit";
import { Button, IconButton } from "@otter/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { MoreHorizontalIcon, UploadIcon, UsersIcon } from "lucide-react";
import { useId, type ReactNode } from "react";
import { Spinner } from "@otter/ui/components/spinner";

import { SHARED, type DriveArtifact, type DriveFolder } from "../shared/api";
import { KINDS, filtering, folderTitle, kindOf, when, type Filters } from "../shared/documents";
import { errorText, type Place } from "../shared/hooks";
import { ActionItems, DocumentContextMenu } from "./action-menu";
import { folderActions } from "./actions";
import { DocumentThumbnail, KIND_ICONS, useWarmPreview } from "./document-thumbnail";
import { DriveMark, SharedMark } from "./drive-mark";
import { SortMenu } from "./list-filters";
import { useDropUpload, useUpload } from "./use-upload";
import { EmptyState } from "@otter/ui/components/empty-state";
import { TitleBar } from "@otter/ui/components/title-bar";

export function Overview({
  go,
  place,
  filters,
  titleLeading,
  titleTrailing,
}: Pick<WorkspaceMainProps, "go" | "titleLeading" | "titleTrailing"> & {
  place: Place;
  filters: Filters;
}) {
  const upload = useUpload(place.folder?.id, go);
  const drop = useDropUpload(place.writable, upload.files);
  const title = place.sharedWithMe
    ? "Shared with me"
    : place.folder
      ? folderTitle(place.folder)
      : "Drive";
  const where = place.sharedWithMe ? SHARED : place.folder?.id;
  const filtered = filtering(filters);

  return (
    <div
      className="relative @container/drive flex min-h-0 min-w-0 flex-1 flex-col"
      {...drop.handlers}
    >
      <TitleBar leading={titleLeading} trailing={titleTrailing}>
        {place.sharedWithMe ? (
          <SharedMark className="@max-[24rem]/drive:hidden" />
        ) : place.drive ? (
          <DriveMark folder={place.drive} className="@max-[24rem]/drive:hidden" />
        ) : null}
        <Crumbs place={place} title={title} go={go} />
        {place.loading ? null : (
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums @max-[24rem]/drive:hidden">
            · {place.documents.length}
          </span>
        )}
        <span className="min-w-0 flex-1" />
        <div className="no-drag toolbar-group">
          <SortMenu sort={filters.sort} />
          {place.writable ? (
            <HintTooltip label="Upload">
              <Button
                size="sm"
                variant="ghost"
                className="@max-[28rem]/drive:size-7 @max-[28rem]/drive:px-0"
                disabled={upload.busy}
                onClick={upload.pick}
              >
                {upload.busy ? <Spinner aria-hidden /> : <UploadIcon />}
                <span className="@max-[28rem]/drive:sr-only">
                  {upload.busy ? "Uploading…" : "Upload"}
                </span>
              </Button>
            </HintTooltip>
          ) : null}
          {place.folder ? <FolderMenu folder={place.folder} go={go} /> : null}
        </div>
      </TitleBar>
      <div key={where} className="min-h-0 flex-1 overflow-y-auto p-(--workspace-gap)">
        {place.error ? (
          <EmptyState
            className="h-full min-h-64"
            title="Couldn't load your documents"
            description={errorText(place.error)}
          />
        ) : place.loading ? (
          <Grid>
            {["a", "b", "c", "d", "e", "f", "g", "h"].map((k) => (
              <div
                key={k}
                className="m-(--workspace-gap) aspect-[4/3] rounded-xl bg-muted/60 motion-safe:animate-pulse"
              />
            ))}
          </Grid>
        ) : place.documents.length === 0 ? (
          <EmptyState
            className="h-full min-h-64"
            title={
              filtered
                ? "No documents match"
                : filters.archived
                  ? "Nothing archived"
                  : "No documents yet"
            }
            description={
              filtered
                ? "Try another filter."
                : place.writable
                  ? "Upload a file, drop one here, or save an attachment from an email."
                  : "Documents shared with you show up here."
            }
          />
        ) : (
          <Grid>
            {place.documents.map((a) => (
              <DocumentCard
                key={a.id}
                artifact={a}
                folderId={place.folder?.id}
                onOpen={() => go({ item: a.id })}
              />
            ))}
          </Grid>
        )}
      </div>
      {drop.over ? (
        <div className="pointer-events-none absolute inset-2 flex items-center justify-center rounded-xl border-2 border-dashed border-primary/70 bg-background/80">
          <p className="text-sm font-medium text-foreground">Drop to upload to {title}</p>
        </div>
      ) : null}
    </div>
  );
}

function Grid({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-workspace">
      {children}
    </div>
  );
}

function DocumentCard({
  artifact,
  folderId,
  onOpen,
}: {
  artifact: DriveArtifact;
  folderId: string | undefined;
  onOpen: () => void;
}) {
  const labelId = useId();
  const previewId = useId();
  const kind = kindOf(artifact);
  const KindIcon = KIND_ICONS[kind];
  const warm = useWarmPreview(artifact);
  return (
    <DocumentContextMenu artifact={artifact} folderId={folderId}>
      <button
        type="button"
        onClick={onOpen}
        aria-labelledby={labelId}
        aria-describedby={previewId}
        {...warm}
        className="group/file flex min-w-0 flex-col items-center gap-workspace rounded-3xl p-(--workspace-gap) text-center outline-none hover:bg-sidebar-row-hover focus-visible:bg-row-highlight focus-visible:ring-2 focus-visible:ring-focus-ring active:bg-row-highlight data-popup-open:bg-row-highlight"
      >
        <div
          id={previewId}
          className="relative aspect-[4/3] w-full overflow-hidden rounded-xl border border-border/70 bg-muted shadow-xs margin:shadow-none motion-safe:transition-transform duration-feedback ease-drawer motion-safe:group-hover/file:-translate-y-0.5 motion-safe:group-focus-visible/file:-translate-y-0.5 motion-safe:group-active/file:scale-[0.98]"
        >
          <DocumentThumbnail artifact={artifact} card />
        </div>
        <div id={labelId} className="flex w-full flex-col items-center gap-0.5">
          <span className="line-clamp-2 wrap-anywhere text-body font-medium text-foreground">
            {artifact.title}
          </span>
          <span className="flex max-w-full items-center gap-1.5 text-xs text-muted-foreground">
            {artifact.shared ? (
              <UsersIcon className="size-3 shrink-0" />
            ) : (
              <KindIcon className="size-3 shrink-0" />
            )}
            <span className="truncate">
              {KINDS[kind].one}
              {artifact.versionCount > 1 ? ` · v${artifact.current?.number ?? ""}` : ""} ·{" "}
              {when(artifact.updatedAt)}
            </span>
          </span>
        </div>
      </button>
    </DocumentContextMenu>
  );
}

function Crumbs({ place, title, go }: { place: Place; title: string; go: WorkspaceProps["go"] }) {
  if (place.sharedWithMe || place.trail.length < 2)
    return <h1 className="truncate text-sm font-medium text-foreground">{title}</h1>;
  const steps =
    place.trail.length > 3 ? [place.trail[0]!, null, ...place.trail.slice(-2)] : place.trail;
  return (
    <nav aria-label="Location" className="no-drag flex min-w-0 items-center gap-0.5 text-sm">
      {steps.map((f, i) => {
        const last = i === steps.length - 1;
        return (
          <span key={f?.id ?? "more"} className="flex min-w-0 items-center gap-0.5">
            {i > 0 ? <span className="px-0.5 text-muted-foreground">›</span> : null}
            {!f ? (
              <span className="text-muted-foreground">…</span>
            ) : last ? (
              <h1 className="truncate font-medium text-foreground">{f.name}</h1>
            ) : (
              <button
                type="button"
                onClick={() => go({ location: f.id })}
                className="truncate rounded-lg px-2 py-1 text-muted-foreground hover:bg-accent-surface hover:text-foreground"
              >
                {folderTitle(f)}
              </button>
            )}
          </span>
        );
      })}
    </nav>
  );
}

function FolderMenu({ folder, go }: { folder: DriveFolder; go: WorkspaceProps["go"] }) {
  const actions = folderActions(folder, { onCreated: (id) => go({ location: id }) });
  if (!actions.some((action) => !("separator" in action))) return null;
  return (
    <DropdownMenu>
      <HintTooltip label="Folder actions">
        <DropdownMenuTrigger render={<IconButton label="Folder actions" />}>
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
      </HintTooltip>
      <DropdownMenuContent align="start" className="min-w-52">
        <ActionItems actions={actions} menu="dropdown" />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

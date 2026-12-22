import { lazy, Suspense, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  ChevronDownIcon,
  DownloadIcon,
  EllipsisIcon,
  FileWarningIcon,
  Maximize2Icon,
  Minimize2Icon,
  UserPlusIcon,
} from "lucide-react";
import type { Artifact, ArtifactVersion } from "@otter/contracts/drive";
import { documentKind } from "#/lib/document-kind";
import { artifactBootstrapQuery } from "#/lib/artifact-query";
import { Button, IconButton } from "@/ui/button";
import { EmptyState } from "@/ui/empty-state";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuCheckItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/ui/menu";
import { HintTooltip } from "@/ui/tooltip";
import { cn } from "@/lib/utils";
import { TitleBand } from "../top-bar";
import { ContentLoading } from "./content-loading";
import { DocumentMenuItems, downloadDocument, shareDocument } from "./document-menu";
import { formatRelative } from "./documents";

const DocumentPreview = lazy(() =>
  import("./document-preview").then((module) => ({
    default: module.DocumentPreview,
  })),
);

/** Where a document is, for its links and API calls. */
export interface DocumentLocation {
  /**
   * The folder you reach it through; undefined for a document shared with
   * you on its own, outside every folder you can open.
   */
  folderId: string | undefined;
  /** The folder in its links. */
  folderSlug: string;
  /** How API calls name it: its slug in `folderId`, or its id. */
  reference: string;
}

function VersionPicker({
  versions,
  selected,
  latest,
  onPick,
}: {
  versions: ArtifactVersion[];
  selected: number;
  latest: number;
  onPick: (version: number) => void;
}) {
  return (
    <DropdownMenu>
      <HintTooltip label="Versions" side="bottom">
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              aria-label={`Version ${selected}, pick another`}
              className="flex h-6 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-xs text-muted-foreground tabular-nums outline-none hover:bg-accent-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus-ring data-popup-open:bg-accent-surface"
            />
          }
        >
          v{selected}
          {selected !== latest ? " (old)" : ""}
          <ChevronDownIcon className="size-3.5" />
        </DropdownMenuTrigger>
      </HintTooltip>
      <DropdownMenuContent className="w-80">
        <DropdownMenuLabel>
          {versions.length} {versions.length === 1 ? "version" : "versions"}
        </DropdownMenuLabel>
        {versions.map((item) => (
          <DropdownMenuCheckItem
            key={item.id}
            checked={item.number === selected}
            className="h-auto py-1.5"
            onClick={() => onPick(item.number)}
          >
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="w-7 shrink-0 text-muted-foreground tabular-nums">
                v{item.number}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{item.label || "Untitled version"}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {formatRelative(item.createdAt)}
                  {item.createdBy ? ` · ${item.createdBy.name}` : ""}
                </span>
              </span>
            </span>
          </DropdownMenuCheckItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function FullWidthToggle({ expanded, onToggle }: { expanded: boolean; onToggle: () => void }) {
  const label = expanded ? "Show the list" : "Full width";
  const Icon = expanded ? Minimize2Icon : Maximize2Icon;
  return (
    <>
      <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border" />
      <HintTooltip label={label} side="bottom">
        <IconButton label={label} aria-pressed={expanded} onClick={onToggle}>
          <Icon className="size-4" />
        </IconButton>
      </HintTooltip>
    </>
  );
}

interface OpenDocument {
  artifact: Artifact;
  selected: ArtifactVersion;
  preview: { url: string; contentType: string };
}

function DocumentContent({
  document: { artifact, selected, preview },
  location: { folderId, folderSlug, reference },
  slug,
  sheet,
  onSheetChange,
  editorActions,
}: {
  document: OpenDocument;
  location: DocumentLocation;
  slug: string;
  sheet: string | undefined;
  onSheetChange: (sheet: string | undefined) => void;
  editorActions: HTMLDivElement | null;
}) {
  const kind = documentKind(preview.contentType, selected.entryPath);
  const label = `${artifact.title}, version ${selected.number}`;
  if (kind === "video")
    return <VideoPlayer key={`${slug}:${selected.number}`} src={preview.url} title={label} />;
  if (kind === "frame")
    return (
      <PreviewFrame
        key={`${slug}:${selected.number}:${preview.url}`}
        src={preview.url}
        title={label}
      />
    );
  return (
    <Suspense fallback={<ContentLoading />}>
      <DocumentPreview
        readOnly={artifact.role === "viewer"}
        actionsContainer={editorActions}
        kind={kind}
        entryPath={selected.entryPath}
        expectedCurrentVersion={artifact.versionCount}
        onSheetChange={onSheetChange}
        folderId={folderId}
        folderSlug={folderSlug}
        selectedSheet={sheet}
        slug={slug}
        reference={reference}
        version={selected.number}
      />
    </Suspense>
  );
}

function useDocumentVersion(
  { folderId, reference }: DocumentLocation,
  version: number | undefined,
) {
  const { data, error } = useQuery(artifactBootstrapQuery(folderId, reference, version));
  const artifact = data?.artifact ?? null;
  const versions = data?.versions ?? [];
  const current = artifact?.currentVersion ?? null;
  const selected =
    versions.find((item) => item.number === version) ??
    versions.find((item) => item.id === current?.id) ??
    current;
  return {
    artifact,
    versions,
    selected,
    latest: current?.number ?? 1,
    opened:
      data?.preview && artifact && selected ? { artifact, selected, preview: data.preview } : null,
    error: error instanceof Error ? error.message : null,
  };
}

/**
 * The main pane with a document open (Otter Mail's reader): its title band
 * holds the title, the version picker, Share and the everyday actions; the
 * document fills the rest.
 */
export function DocumentViewer({
  location,
  slug,
  version,
  sheet,
  onSheetChange,
  headerLeading,
  expanded,
  onToggleExpanded,
  roundedLeft,
}: {
  location: DocumentLocation;
  /** The document's slug, from its link. */
  slug: string;
  version?: number | undefined;
  sheet?: string | undefined;
  onSheetChange: (sheet: string | undefined) => void;
  headerLeading?: ReactNode;
  /** The sidebar and list are hidden, giving the document the window. */
  expanded: boolean;
  /** Absent on a phone, where the document always has the window. */
  onToggleExpanded?: (() => void) | undefined;
  /** Nothing to the viewer's left: its bottom-left corner follows the panel's. */
  roundedLeft: boolean;
}) {
  const navigate = useNavigate();
  const [editorActions, setEditorActions] = useState<HTMLDivElement | null>(null);
  const { folderId, folderSlug } = location;
  const { artifact, versions, selected, latest, opened, error } = useDocumentVersion(
    location,
    version,
  );

  const openVersion = (number: number) =>
    void navigate(
      number === latest
        ? {
            to: "/$folderSlug/a/$slug",
            params: { folderSlug, slug },
            search: (current) => ({ ...current, sheet }),
          }
        : {
            to: "/$folderSlug/a/$slug/$version",
            params: { folderSlug, slug, version: `v${number}` },
            search: (current) => ({ ...current, sheet }),
          },
    );

  const menu = artifact ? (
    <DocumentMenuItems
      artifact={artifact}
      folderId={folderId}
      {...(selected ? { version: selected.number } : {})}
      onMoved={(moved, destination) =>
        void navigate({
          to: "/$folderSlug/a/$slug",
          params: { folderSlug: destination.slug, slug: moved.slug },
        })
      }
      onDeleted={() =>
        void navigate({
          to: "/home",
          search: (current) => ({ ...current, sheet: undefined }),
        })
      }
    />
  ) : null;
  const versionPicker = selected ? (
    <VersionPicker
      versions={versions}
      selected={selected.number}
      latest={latest}
      onPick={openVersion}
    />
  ) : null;

  return (
    <div className="flex h-full min-w-0 flex-col">
      <TitleBand className="gap-1.5">
        {headerLeading}
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {artifact ? (
            <>
              <ContextMenu>
                <ContextMenuTrigger
                  render={<h1 className="min-w-0 truncate text-sm font-medium text-foreground" />}
                >
                  {artifact.title}
                </ContextMenuTrigger>
                <ContextMenuContent className="min-w-56">{menu}</ContextMenuContent>
              </ContextMenu>
              {versionPicker}
              {artifact.archivedAt ? (
                <span className="shrink-0 rounded-md bg-warning-surface px-1.5 py-0.5 text-2xs text-warning-foreground">
                  Archived
                </span>
              ) : null}
            </>
          ) : (
            <span className="h-3.5 w-40 animate-skeleton rounded-full bg-accent-surface" />
          )}
        </div>

        <div ref={setEditorActions} className="flex items-center empty:hidden" />
        {artifact ? (
          <>
            <Button
              size="sm"
              variant={artifact.role === "viewer" ? "outline" : "accent"}
              className="me-1 rounded-full px-3"
              onClick={() => shareDocument(artifact, folderId)}
            >
              <UserPlusIcon className="size-3.5" />
              Share
            </Button>
            <HintTooltip label="Download" side="bottom">
              <IconButton
                label={`Download ${artifact.title}`}
                onClick={() => void downloadDocument(artifact, folderId, selected?.number)}
              >
                <DownloadIcon className="size-4" />
              </IconButton>
            </HintTooltip>
            <DropdownMenu>
              <HintTooltip label="More" side="bottom">
                <DropdownMenuTrigger render={<IconButton label="Document actions" />}>
                  <EllipsisIcon className="size-4" />
                </DropdownMenuTrigger>
              </HintTooltip>
              <DropdownMenuContent align="end" className="min-w-56">
                {menu}
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        ) : null}
        {onToggleExpanded ? (
          <FullWidthToggle expanded={expanded} onToggle={onToggleExpanded} />
        ) : null}
      </TitleBand>

      <div className={cn("flex min-h-0 flex-1", roundedLeft && "pl-px")}>
        <div
          className={cn(
            "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
            roundedLeft && "rounded-bl-[calc(var(--radius-xl)-1px)]",
          )}
        >
          {error ? (
            <EmptyState
              className="h-full"
              icon={FileWarningIcon}
              title="Couldn’t open this document"
              description={error}
            />
          ) : opened ? (
            <DocumentContent
              document={opened}
              location={location}
              slug={slug}
              sheet={sheet}
              onSheetChange={onSheetChange}
              editorActions={editorActions}
            />
          ) : (
            <ContentLoading />
          )}
        </div>
      </div>
    </div>
  );
}

export function PreviewFrame({ src, title }: { src: string; title: string }) {
  return (
    <iframe
      className="size-full border-0 bg-white [color-scheme:light]"
      src={src}
      title={title}
      // oxlint-disable-next-line react/iframe-missing-sandbox -- The preview is on the cookie-isolated content origin, so its scripts can't reach the app.
      sandbox="allow-same-origin allow-scripts allow-forms allow-popups allow-downloads allow-modals"
      referrerPolicy="no-referrer"
    />
  );
}

/**
 * A video document. The preview URL starts a content session and redirects to
 * the file, so it's kept from the first render: a refetched bootstrap brings
 * a new URL, which would restart the video.
 */
export function VideoPlayer({ src, title }: { src: string; title: string }) {
  const [source] = useState(src);
  return (
    <div className="flex size-full items-center justify-center bg-black">
      <video
        className="size-full object-contain"
        src={source}
        aria-label={title}
        controls
        playsInline
        preload="metadata"
      />
    </div>
  );
}

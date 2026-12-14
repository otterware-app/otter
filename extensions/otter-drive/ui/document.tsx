import type { WorkspaceMainProps } from "@otter/otter-web/extension-kit";
import { toast } from "@otter/ui/components/toast";
import { useBlocker } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  DownloadIcon,
  LinkIcon,
  HistoryIcon,
  MoreHorizontalIcon,
  PencilIcon,
  UserPlusIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, IconButton } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { Input } from "@otter/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import { HintTooltip } from "@otter/ui/components/tooltip";

import { ActionItems } from "./action-menu";
import { downloadDocument, shareDocument, useDocumentActions } from "./actions";
import { copy } from "./clipboard";
import { driveApi, type DriveArtifact } from "../shared/api";
import { editable, type Edit } from "./document-edit";
import { Editor } from "./editor";
import { when } from "../shared/documents";
import { errorText } from "../shared/hooks";
import { DocumentPreview } from "./document-preview";
import { useDocument } from "./use-document";
import { EmptyState } from "@otter/ui/components/empty-state";
import { TitleBar } from "@otter/ui/components/title-bar";

export function DocumentView({
  id,
  folderId,
  location,
  go,
  titleLeading,
  titleTrailing,
}: WorkspaceMainProps & { id: string; folderId: string | undefined }) {
  const { artifact, error, shown, versions, version, setVersion, reload, promote, rename } =
    useDocument(id, folderId);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [editing, setEditing] = useState<{
    edit: Edit;
    source: { version: number; count: number };
  } | null>(null);
  const [draft, setDraft] = useState<Edit | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const back = () => go({ location });
  const discarded = useRef(false);
  const blocker = useBlocker({
    shouldBlockFn: () => draft !== null && !saving,
    enableBeforeUnload: () => draft !== null,
    withResolver: true,
  });
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (target?.closest("input, textarea, [contenteditable], [role=dialog]")) return;
      if (editing) return;
      back();
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  });

  const canEdit = artifact !== undefined && artifact.role !== "viewer";
  const source = canEdit && !artifact.archived && version === null ? shown : undefined;
  const startEdit = useMemo(() => editable(source), [source]);
  const save = async () => {
    if (!draft || !editing) return setEditing(null);
    setSaving(true);
    try {
      const saved = await driveApi.saveEdit(id, folderId, draft, editing.source);
      setEditing(null);
      setDraft(null);
      await reload();
      toast.success(`Saved as version ${saved.current?.number ?? ""}`);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setSaving(false);
    }
  };
  const finishRename = (title: string) => {
    setRenaming(null);
    void rename(title);
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <TitleBar leading={titleLeading} trailing={titleTrailing}>
        <HintTooltip label="Back to documents" hint="Esc">
          <IconButton label="Back to documents" className="no-drag rounded-pill" onClick={back}>
            <ArrowLeftIcon />
          </IconButton>
        </HintTooltip>
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          {renaming !== null ? (
            <Input
              autoFocus
              value={renaming}
              maxLength={200}
              aria-label="Title"
              className="no-drag h-7 max-w-md text-sm font-medium"
              onChange={(e) => setRenaming(e.target.value)}
              onBlur={() => finishRename(renaming)}
              onKeyDown={(e) => {
                if (e.key === "Enter") finishRename(renaming);
                if (e.key === "Escape") {
                  e.preventDefault();
                  setRenaming(null);
                }
              }}
            />
          ) : (
            <button
              type="button"
              title={canEdit ? "Rename" : undefined}
              disabled={!canEdit}
              onClick={() => artifact && setRenaming(artifact.title)}
              className="no-drag min-w-0 truncate rounded-lg px-2 py-1 text-left text-sm font-medium text-foreground enabled:hover:bg-accent-surface"
            >
              {artifact?.title ?? "Loading…"}
            </button>
          )}
          {artifact?.current ? (
            <span className="shrink-0 truncate text-xs text-muted-foreground">
              {when(artifact.updatedAt)}
              {artifact.current.createdBy ? ` · ${artifact.current.createdBy}` : ""}
            </span>
          ) : null}
        </div>
        {artifact && artifact.versionCount > 1 && versions && !editing ? (
          <Select
            value={String(version ?? artifact.current?.number ?? "")}
            items={versions.map((v) => ({
              value: String(v.number),
              label: `v${v.number} · ${v.label}`,
            }))}
            onValueChange={(v) => {
              if (v !== null) setVersion(Number(v) === artifact.current?.number ? null : Number(v));
            }}
          >
            <SelectTrigger
              aria-label="Version"
              variant="pill"
              className="no-drag h-7 w-auto gap-1 text-body"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {versions.map((v) => (
                <SelectItem key={v.number} value={String(v.number)}>
                  v{v.number} · {v.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        {artifact && version !== null && canEdit && !artifact.archived && !editing ? (
          <Button size="sm" className="no-drag" onClick={() => void promote(version)}>
            <HistoryIcon />
            Make current
          </Button>
        ) : null}
        {editing ? (
          <div className="no-drag flex items-center gap-workspace">
            <Button
              size="sm"
              disabled={saving}
              onClick={() => (draft ? setConfirmDiscard(true) : setEditing(null))}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={saving || !draft}
              onClick={() => void save()}
            >
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
        ) : artifact ? (
          <>
            {startEdit ? (
              <Button
                size="sm"
                className="no-drag rounded-pill"
                onClick={() =>
                  artifact.current &&
                  setEditing({
                    edit: startEdit,
                    source: { version: artifact.current.number, count: artifact.versionCount },
                  })
                }
              >
                <PencilIcon />
                Edit
              </Button>
            ) : null}
            <DocumentButtons
              artifact={artifact}
              folderId={folderId}
              version={version}
              onGone={back}
            />
          </>
        ) : null}
      </TitleBar>
      <div className="flex min-h-0 flex-1 flex-col p-1">
        {error ? (
          <EmptyState
            className="h-full min-h-64"
            title="Couldn't open this document"
            description={errorText(error)}
            actions={<Button onClick={back}>Back to documents</Button>}
          />
        ) : !shown ? (
          <div className="flex-1 animate-pulse rounded-lg bg-muted/50" />
        ) : editing ? (
          <Editor
            value={draft ?? editing.edit}
            markdown={shown.kind === "markdown"}
            disabled={saving}
            onChange={setDraft}
          />
        ) : (
          <DocumentPreview preview={shown} />
        )}
      </div>
      {confirmDiscard || blocker.status === "blocked" ? (
        <Dialog
          open
          title="Discard your changes?"
          description="They haven't been saved as a version."
          onOpenChange={(o) => {
            if (o || discarded.current) return;
            setConfirmDiscard(false);
            if (blocker.status === "blocked") blocker.reset();
          }}
          confirmLabel="Discard"
          confirmVariant="destructive"
          onConfirm={() => {
            // The dialog also closes after confirming. Only a cancellation resets the blocker.
            discarded.current = true;
            requestAnimationFrame(() => (discarded.current = false));
            setConfirmDiscard(false);
            setDraft(null);
            setEditing(null);
            if (blocker.status === "blocked") blocker.proceed();
          }}
        />
      ) : null}
    </div>
  );
}

function DocumentButtons({
  artifact,
  folderId,
  version,
  onGone,
}: {
  artifact: DriveArtifact;
  folderId: string | undefined;
  version: number | null;
  onGone: () => void;
}) {
  const actions = useDocumentActions(artifact, { folderId, version, onGone });
  return (
    <div className="no-drag toolbar-group">
      <Button size="sm" variant="ghost" onClick={() => shareDocument(artifact, folderId)}>
        <UserPlusIcon />
        Share
      </Button>
      <HintTooltip label="Copy link">
        <IconButton label="Copy link" onClick={() => void copy(artifact.url, "Link copied")}>
          <LinkIcon />
        </IconButton>
      </HintTooltip>
      <HintTooltip label="Download">
        <IconButton label="Download" onClick={() => downloadDocument(artifact, folderId, version)}>
          <DownloadIcon />
        </IconButton>
      </HintTooltip>
      <DropdownMenu>
        <HintTooltip label="More">
          <DropdownMenuTrigger render={<IconButton label="Document actions" />}>
            <MoreHorizontalIcon />
          </DropdownMenuTrigger>
        </HintTooltip>
        <DropdownMenuContent align="end" className="min-w-56">
          <ActionItems actions={actions} menu="dropdown" />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

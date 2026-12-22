import {
  useCommandHandlers,
  useCommandScope,
  useShortcutLabel,
  type WorkspaceMainProps,
} from "@otter/otter-web/extension-kit";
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
import { useMemo, useRef, useState } from "react";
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

type Editing = { edit: Edit; source: { version: number; count: number } };

function useEditing(id: string, folderId: string | undefined, reload: () => Promise<unknown>) {
  const [editing, setEditing] = useState<Editing | null>(null);
  const [draft, setDraft] = useState<Edit | null>(null);
  const [saving, setSaving] = useState(false);

  const stop = () => {
    setDraft(null);
    setEditing(null);
  };
  const save = async () => {
    if (!draft || !editing) return setEditing(null);
    setSaving(true);
    try {
      const saved = await driveApi.saveEdit(id, folderId, draft, editing.source);
      stop();
      await reload();
      toast.success(`Saved as version ${saved.current?.number ?? ""}`);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setSaving(false);
    }
  };

  return { editing, draft, saving, start: setEditing, change: setDraft, stop, save };
}

function useDiscardConfirmation(unsaved: boolean, saving: boolean, discard: () => void) {
  const [asked, setAsked] = useState(false);
  const discarded = useRef(false);
  const blocker = useBlocker({
    shouldBlockFn: () => unsaved && !saving,
    enableBeforeUnload: () => unsaved,
    withResolver: true,
  });

  const cancel = () => {
    const closingAfterConfirm = discarded.current;
    if (closingAfterConfirm) return;
    setAsked(false);
    if (blocker.status === "blocked") blocker.reset();
  };
  const confirm = () => {
    discarded.current = true;
    requestAnimationFrame(() => (discarded.current = false));
    setAsked(false);
    discard();
    if (blocker.status === "blocked") blocker.proceed();
  };
  return {
    open: asked || blocker.status === "blocked",
    ask: () => setAsked(true),
    cancel,
    confirm,
  };
}

function TitleField({
  title,
  editable,
  onRename,
}: {
  title: string | undefined;
  editable: boolean;
  onRename: (title: string) => void;
}) {
  const [renaming, setRenaming] = useState<string | null>(null);
  if (renaming === null)
    return (
      <button
        type="button"
        title={editable ? "Rename" : undefined}
        disabled={!editable}
        onClick={() => title !== undefined && setRenaming(title)}
        className="no-drag min-w-0 truncate rounded-lg px-2 py-1 text-left text-sm font-medium text-foreground enabled:hover:bg-accent-surface"
      >
        {title ?? "Loading…"}
      </button>
    );
  const finish = () => {
    setRenaming(null);
    onRename(renaming);
  };
  return (
    <Input
      autoFocus
      value={renaming}
      maxLength={200}
      aria-label="Title"
      className="no-drag h-7 max-w-md text-sm font-medium"
      onChange={(e) => setRenaming(e.target.value)}
      onBlur={finish}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish();
        if (e.key === "Escape") {
          e.preventDefault();
          setRenaming(null);
        }
      }}
    />
  );
}

function ReadingButtons({
  artifact,
  folderId,
  document: { versions, version, setVersion, promote },
  startEdit,
  onEdit,
  onGone,
}: {
  artifact: DriveArtifact;
  folderId: string | undefined;
  document: ReturnType<typeof useDocument>;
  startEdit: Edit | null;
  onEdit: (editing: Editing) => void;
  onGone: () => void;
}) {
  const { current } = artifact;
  return (
    <>
      {artifact.versionCount > 1 && versions ? (
        <Select
          value={String(version ?? current?.number ?? "")}
          items={versions.map((v) => ({
            value: String(v.number),
            label: `v${v.number} · ${v.label}`,
          }))}
          onValueChange={(v) => {
            if (v !== null) setVersion(Number(v) === current?.number ? null : Number(v));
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
      {version !== null && changeable(artifact) ? (
        <Button size="sm" className="no-drag" onClick={() => void promote(version)}>
          <HistoryIcon />
          Make current
        </Button>
      ) : null}
      {startEdit ? (
        <Button
          size="sm"
          className="no-drag rounded-pill"
          onClick={() =>
            current &&
            onEdit({
              edit: startEdit,
              source: { version: current.number, count: artifact.versionCount },
            })
          }
        >
          <PencilIcon />
          Edit
        </Button>
      ) : null}
      <DocumentButtons artifact={artifact} folderId={folderId} version={version} onGone={onGone} />
    </>
  );
}

function DocumentBody({
  document: { error, shown },
  edits: { editing, draft, saving, change },
  onBack,
}: {
  document: ReturnType<typeof useDocument>;
  edits: ReturnType<typeof useEditing>;
  onBack: () => void;
}) {
  if (error)
    return (
      <EmptyState
        className="h-full min-h-64"
        title="Couldn't open this document"
        description={errorText(error)}
        actions={<Button onClick={onBack}>Back to documents</Button>}
      />
    );
  if (!shown) return <div className="flex-1 animate-pulse rounded-lg bg-muted/50" />;
  if (!editing) return <DocumentPreview preview={shown} />;
  return (
    <Editor
      value={draft ?? editing.edit}
      markdown={shown.kind === "markdown"}
      disabled={saving}
      onChange={change}
    />
  );
}

const changeable = (artifact: DriveArtifact) => artifact.role !== "viewer" && !artifact.archived;

export function DocumentView({
  id,
  folderId,
  location,
  go,
  titleLeading,
  titleTrailing,
}: WorkspaceMainProps & { id: string; folderId: string | undefined }) {
  const document = useDocument(id, folderId);
  const { artifact, version } = document;
  const edits = useEditing(id, folderId, document.reload);
  const { editing, draft, saving } = edits;
  const discarding = useDiscardConfirmation(draft !== null, saving, edits.stop);
  const back = () => go({ location });
  const backShortcut = useShortcutLabel("drive.back");
  useCommandScope(editing ? null : "drive.document");
  useCommandHandlers({ "drive.back": back });

  const editsCurrent = artifact !== undefined && changeable(artifact) && version === null;
  const source = editsCurrent ? document.shown : undefined;
  const startEdit = useMemo(() => editable(source), [source]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <TitleBar leading={titleLeading} trailing={titleTrailing}>
        <HintTooltip label="Back to documents" hint={backShortcut}>
          <IconButton label="Back to documents" className="no-drag rounded-pill" onClick={back}>
            <ArrowLeftIcon />
          </IconButton>
        </HintTooltip>
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          <TitleField
            title={artifact?.title}
            editable={artifact !== undefined && artifact.role !== "viewer"}
            onRename={(title) => void document.rename(title)}
          />
          {artifact?.current ? (
            <span className="shrink-0 truncate text-xs text-muted-foreground">
              {when(artifact.updatedAt)}
              {artifact.current.createdBy ? ` · ${artifact.current.createdBy}` : ""}
            </span>
          ) : null}
        </div>
        {editing ? (
          <div className="no-drag flex items-center gap-workspace">
            <Button size="sm" disabled={saving} onClick={draft ? discarding.ask : edits.stop}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={saving || !draft}
              onClick={() => void edits.save()}
            >
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
        ) : artifact ? (
          <ReadingButtons
            artifact={artifact}
            folderId={folderId}
            document={document}
            startEdit={startEdit}
            onEdit={edits.start}
            onGone={back}
          />
        ) : null}
      </TitleBar>
      <div className="flex min-h-0 flex-1 flex-col p-1">
        <DocumentBody document={document} edits={edits} onBack={back} />
      </div>
      {discarding.open ? (
        <Dialog
          open
          title="Discard your changes?"
          description="They haven't been saved as a version."
          onOpenChange={(open) => {
            if (!open) discarding.cancel();
          }}
          confirmLabel="Discard"
          confirmVariant="destructive"
          onConfirm={discarding.confirm}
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

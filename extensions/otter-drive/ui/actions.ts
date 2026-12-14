import { openLink } from "@otter/otter-web/extension-kit";
import { toast } from "@otter/ui/components/toast";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FolderInputIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  LinkIcon,
  PencilIcon,
  SparklesIcon,
  Trash2Icon,
  UploadIcon,
  UserPlusIcon,
  UsersIcon,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ComponentType } from "react";

import { driveApi, type DriveArtifact, type DriveFolder } from "../shared/api";
import { agentPrompt, documentAccess, folderAccess } from "../shared/documents";
import { errorText, useDriveStatus, useFolders, useRefresh } from "../shared/hooks";
import { copy } from "./clipboard";
import { share } from "./share";

type Icon = ComponentType<{ className?: string }>;
export type Action =
  | { id: string; label: string; Icon: Icon; run: () => void; destructive?: boolean }
  | { id: string; label: string; Icon: Icon; items: Action[] }
  | { id: string; separator: true };

const separator = (id: string): Action => ({ id: `separator-${id}`, separator: true });

export function useDriveAction() {
  const refresh = useRefresh();
  return async (action: () => Promise<unknown>, done?: string) => {
    try {
      await action();
      await refresh();
      if (done) toast.success(done);
      return true;
    } catch (error) {
      toast.error(errorText(error));
      return false;
    }
  };
}

export function useFolderList() {
  const status = useDriveStatus();
  return useFolders(status.data?.connected === true).data ?? [];
}

export function shareDocument(artifact: DriveArtifact, folderId: string | undefined) {
  share({
    type: "artifact",
    id: artifact.id,
    name: artifact.title,
    url: artifact.url,
    ...(folderId ? { folderId } : {}),
  });
}

export function downloadDocument(
  artifact: DriveArtifact,
  folderId: string | undefined,
  version?: number | null,
) {
  const id = toast.loading(`Downloading ${artifact.title}…`);
  void driveApi.download(artifact.id, folderId, version ?? undefined).then(
    (saved) => (saved ? toast.update(id, "success", "Downloaded") : toast.close(id)),
    (error: unknown) => toast.update(id, "error", errorText(error)),
  );
}

export function useDocumentActions(
  a: DriveArtifact,
  options: {
    folderId: string | undefined;
    version?: number | null;
    onGone?: () => void;
  },
): Action[] {
  const run = useDriveAction();
  const qc = useQueryClient();
  const list = useFolderList();
  const { folderId, version, onGone } = options;
  // Drive moves a document only for its owner, into folders they own.
  const { canEdit, owner, destinations } = documentAccess(a, list);
  return [
    {
      id: "share",
      label: "Share…",
      Icon: UserPlusIcon,
      run: () => shareDocument(a, folderId),
    },
    {
      id: "open",
      label: "Open in Otter Drive",
      Icon: ExternalLinkIcon,
      run: () => openLink(a.url),
    },
    { id: "link", label: "Copy link", Icon: LinkIcon, run: () => copy(a.url, "Link copied") },
    {
      id: "prompt",
      label: "Copy prompt for an agent",
      Icon: SparklesIcon,
      run: () => copy(agentPrompt(a), "Prompt copied: paste it into your agent"),
    },
    {
      id: "download",
      label: "Download",
      Icon: DownloadIcon,
      run: () => downloadDocument(a, folderId, version),
    },
    separator("edit"),
    ...(canEdit && !a.archived
      ? [
          {
            id: "version",
            label: "Upload new version…",
            Icon: UploadIcon,
            run: () =>
              void run(async () => {
                const done = await driveApi.uploadVersion(a.id, folderId);
                if (!done) return;
                await qc.resetQueries({ queryKey: ["otter-drive", "preview", a.id] });
                toast.success(`Uploaded version ${done.current?.number ?? ""}`);
              }),
          },
        ]
      : []),
    ...(destinations.length
      ? [
          {
            id: "move",
            label: "Move to",
            Icon: FolderInputIcon,
            items: destinations.map(({ folder: f, path }) => ({
              id: f.id,
              label: path,
              Icon: FolderOpenIcon,
              run: () =>
                void run(() => driveApi.move(a.id, folderId, f.id), `Moved to ${path}`).then(
                  (ok) => ok && onGone?.(),
                ),
            })),
          },
        ]
      : []),
    separator("archive"),
    ...(canEdit
      ? [
          {
            id: "archive",
            label: a.archived ? "Restore" : "Archive",
            Icon: a.archived ? ArchiveRestoreIcon : ArchiveIcon,
            run: () =>
              void run(
                () => driveApi.setArchived(a.id, folderId, !a.archived),
                a.archived ? "Restored" : "Archived",
              ).then((ok) => ok && !a.archived && onGone?.()),
          },
        ]
      : []),
    ...(a.archived && owner
      ? [
          {
            id: "delete",
            label: "Delete permanently…",
            Icon: Trash2Icon,
            destructive: true,
            run: () => openDialog({ type: "deleteDocument", artifact: a, folderId, onGone }),
          },
        ]
      : []),
  ];
}

export function folderActions(
  folder: DriveFolder,
  options: { onOpen?: () => void; onCreated?: (id: string) => void } = {},
): Action[] {
  const { writable, shareable, renamable, own } = folderAccess(folder);
  return [
    ...(options.onOpen
      ? [{ id: "open", label: "Open", Icon: FolderOpenIcon, run: options.onOpen }]
      : []),
    ...(writable
      ? [
          {
            id: "new",
            label: "New folder…",
            Icon: FolderPlusIcon,
            run: () =>
              openDialog({ type: "newFolder", parent: folder, onCreated: options.onCreated }),
          },
        ]
      : []),
    ...(shareable
      ? [
          {
            id: "share",
            label: folder.kind === "shared" ? "Manage members…" : "Share…",
            Icon: folder.kind === "shared" ? UsersIcon : UserPlusIcon,
            run: () =>
              share({
                type: "folder",
                id: folder.id,
                name: folder.name,
              }),
          },
        ]
      : []),
    separator("change"),
    ...(renamable
      ? [
          {
            id: "rename",
            label: "Rename…",
            Icon: PencilIcon,
            run: () => openDialog({ type: "renameFolder", folder }),
          },
        ]
      : []),
    ...(own
      ? [
          {
            id: "move",
            label: "Move to…",
            Icon: FolderInputIcon,
            run: () => openDialog({ type: "moveFolder", folder }),
          },
          separator("delete"),
          {
            id: "delete",
            label: "Delete…",
            Icon: Trash2Icon,
            destructive: true,
            run: () => openDialog({ type: "deleteFolder", folder }),
          },
        ]
      : []),
  ];
}

export type DialogRequest =
  | { type: "newFolder"; parent: DriveFolder; onCreated?: (id: string) => void }
  | { type: "renameFolder"; folder: DriveFolder }
  | { type: "moveFolder"; folder: DriveFolder }
  | { type: "deleteFolder"; folder: DriveFolder }
  | {
      type: "deleteDocument";
      artifact: DriveArtifact;
      folderId: string | undefined;
      onGone?: () => void;
    };

const listeners = new Set<(request: DialogRequest) => void>();
export function openDialog(request: DialogRequest): void {
  for (const listener of listeners) listener(request);
}

export function useActionDialog() {
  const [request, setRequest] = useState<DialogRequest | null>(null);
  useEffect(() => {
    listeners.add(setRequest);
    return () => void listeners.delete(setRequest);
  }, []);
  return { request, close: () => setRequest(null) };
}

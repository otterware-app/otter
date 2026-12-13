import { clientFor } from "@otter/client/bridge";

import type {
  DriveCalls,
  DriveFolder,
  ShareTarget,
  StorageChange,
  ShareRole,
} from "./operations.ts";
export type {
  DriveRole,
  DriveFolder,
  DriveVersion,
  DriveArtifact,
  DrivePreview,
  ShareTarget,
  DrivePerson,
  ApiKey,
  StorageChange,
  AccessEntry,
  DriveStorage,
  ShareRole,
  Sharing,
  StorageBackend,
  StorageLocation,
  DriveMember,
} from "./operations.ts";

export const SHARED = "shared";

const ipc = clientFor<DriveCalls>();

export const driveApi = {
  status: () => ipc("otterDrive:status"),
  drives: () => ipc("otterDrive:drives"),
  folders: () => ipc("otterDrive:folders"),
  setDriveHidden: (id: string, hidden: boolean) => ipc("otterDrive:setDriveHidden", { id, hidden }),
  saved: (what: "folders" | "artifacts" | "shared", folderId?: string) =>
    ipc("otterDrive:saved", { what, folderId }),
  artifacts: (folderId: string, archived = false) =>
    ipc("otterDrive:artifacts", { folderId, archived }),
  shared: () => ipc("otterDrive:shared"),
  search: (query: string) => ipc("otterDrive:search", { query }),
  artifact: (id: string, folderId?: string) => ipc("otterDrive:artifact", { id, folderId }),
  versions: (id: string, folderId?: string) => ipc("otterDrive:versions", { id, folderId }),
  preview: (id: string, folderId?: string, version?: number) =>
    ipc("otterDrive:preview", { id, folderId, version }),
  /** Where files are kept: the folder's newest small documents, kept ahead, in the background. */
  prefetch: (folderId: string) => ipc("otterDrive:prefetch", { folderId }),
  /** The iPhone's player: where it streams a video from, and the headers to send. */
  stream: (id: string, folderId?: string, version?: number) =>
    ipc("otterDrive:stream", { id, folderId, version }),
  rename: (id: string, folderId: string | undefined, title: string) =>
    ipc("otterDrive:rename", { id, folderId, title }),
  setArchived: (id: string, folderId: string | undefined, archived: boolean) =>
    ipc("otterDrive:setArchived", { id, folderId, archived }),
  thumbnail: (id: string, folderId?: string) => ipc("otterDrive:thumbnail", { id, folderId }),
  download: (id: string, folderId: string | undefined, version?: number) =>
    ipc("otterDrive:download", { id, folderId, version }),
  uploadVersion: (id: string, folderId: string | undefined) =>
    ipc("otterDrive:uploadVersion", { id, folderId }),
  move: (id: string, folderId: string | undefined, destination: string) =>
    ipc("otterDrive:move", { id, folderId, destination }),
  deletePermanently: (id: string, folderId: string | undefined) =>
    ipc("otterDrive:deletePermanently", { id, folderId }),
  createFolder: (parentId: string, name: string) =>
    ipc("otterDrive:createFolder", { folderId: parentId, name }),
  updateFolder: (id: string, change: { name?: string; parentId?: string }) =>
    ipc("otterDrive:updateFolder", { folderId: id, ...change }),
  deleteFolder: (id: string) => ipc("otterDrive:deleteFolder", { folderId: id }),
  sharing: (target: ShareTarget) => ipc("otterDrive:sharing", target),
  sharePeople: (
    target: ShareTarget,
    input: { emails: string[]; role: ShareRole; notify: boolean; message?: string },
  ) => ipc("otterDrive:sharePeople", { ...target, ...input }),
  setShareRole: (target: ShareTarget, entryId: string, role: ShareRole | null) =>
    ipc("otterDrive:setShareRole", { ...target, entryId, role }),
  setShareLink: (target: ShareTarget, role: ShareRole | null) =>
    ipc("otterDrive:setShareLink", { ...target, role }),
  people: (query: string) => ipc("otterDrive:people", { query }),
  me: () => ipc("otterDrive:me"),
  resolveLink: (href: string) => ipc("otterDrive:resolveLink", { href }),
  createDrive: (name: string) => ipc("otterDrive:createDrive", { name }),
  renameDrive: (driveId: string, name: string) => ipc("otterDrive:renameDrive", { driveId, name }),
  deleteDrive: (driveId: string) => ipc("otterDrive:deleteDrive", { driveId }),
  driveMembers: (driveId: string) => ipc("otterDrive:driveMembers", { driveId }),
  transferDrive: (driveId: string, userId: string) =>
    ipc("otterDrive:transferDrive", { driveId, userId }),
  storage: (driveId: string) => ipc("otterDrive:storage", { driveId }),
  changeStorage: (driveId: string, change: StorageChange) =>
    ipc("otterDrive:changeStorage", { driveId, ...change }),
  apiKeys: () => ipc("otterDrive:apiKeys"),
  createApiKey: (name: string) => ipc("otterDrive:createApiKey", { name }),
  revokeApiKey: (keyId: string) => ipc("otterDrive:revokeApiKey", { keyId }),
  saveEdit: (
    id: string,
    folderId: string | undefined,
    edit: { text: string } | { sheets: { name: string; rows: string[][] }[] },
    source: { version: number; count: number },
  ) => ipc("otterDrive:saveEdit", { id, folderId, edit, source }),
  promoteVersion: (id: string, folderId: string | undefined, version: number) =>
    ipc("otterDrive:promoteVersion", { id, folderId, version }),
  uploadPicked: (folderId: string) => ipc("otterDrive:uploadPicked", { folderId }),
  uploadBytes: (folderId: string, file: { name: string; type: string; base64: string }) =>
    ipc("otterDrive:uploadBytes", { folderId, ...file }),
  publish: (input: {
    folderId: string;
    accountId: string;
    messageId: string;
    attachmentId?: string;
    title: string;
  }) => ipc("otterDrive:publish", input),
};

export const driveLabel = (folder: Pick<DriveFolder, "kind" | "name">) =>
  folder.kind === "personal" ? "My Drive" : folder.name;

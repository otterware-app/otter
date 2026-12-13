import type {
  AccessEntry,
  Artifact,
  ArtifactVersion,
  DriveMember,
  DriveStorage,
  Folder,
  Person,
  ShareRole,
  Sharing,
  SharingResponse,
  StorageBackend,
  StorageLocation,
} from "@otter/contracts/drive";

export type { AccessEntry, DriveStorage, ShareRole, Sharing, StorageBackend, StorageLocation };

export type DriveRole = Folder["role"];
export type DriveFolder = Omit<Folder, "ownerUserId" | "shared"> & { shared: boolean };
export type DriveVersion = Omit<ArtifactVersion, "id" | "createdBy" | "contentHash"> & {
  createdBy: string | null;
};
export type DriveArtifact = Pick<
  Artifact,
  "id" | "folderId" | "slug" | "title" | "description" | "updatedAt" | "url" | "versionCount"
> & {
  role: DriveRole | null;
  shared: boolean;
  archived: boolean;
  thumbnailUrl: string | null;
  current: DriveVersion | null;
};
export type DrivePreview =
  | { kind: "markdown" | "table" | "text"; text: string; delimiter?: string; truncated: boolean }
  | { kind: "workbook"; sheets: { name: string; rows: string[][] }[]; truncated: boolean }
  /** A link on Drive's host, good until `expiresAt`; or, on the iPhone, a file kept there. */
  | { kind: "video"; url: string; expiresAt?: string }
  | { kind: "image"; url: string; expiresAt?: string }
  | { kind: "frame"; url: string; expiresAt?: string };

export type ShareTarget = { type: "folder" | "artifact"; id: string; folderId?: string };
export type DrivePerson = Person;
export type { DriveMember };
export type ApiKey = { id: string; name: string | null; start: string | null; createdAt: string };
export type StorageChange =
  | { action: "connect"; input: Record<string, string | boolean> }
  | { action: "default"; backendId: string | null }
  | { action: "keys"; backendId: string; keys: Record<string, string> }
  | { action: "verify" | "disconnect"; backendId: string };

export interface DriveCalls {
  "otterDrive:status"(): { connected: boolean; hidden: string[] };
  "otterDrive:drives"(): DriveFolder[];
  "otterDrive:folders"(): DriveFolder[];
  "otterDrive:setDriveHidden"(params: { id: string; hidden: boolean }): void;
  "otterDrive:saved"(params: {
    what: "folders" | "artifacts" | "shared";
    folderId?: string;
  }): { at: number; data: DriveFolder[] | DriveArtifact[] } | null;
  "otterDrive:artifacts"(params: { folderId: string; archived: boolean }): DriveArtifact[];
  "otterDrive:shared"(): DriveArtifact[];
  "otterDrive:search"(params: { query: string }): DriveArtifact[];
  "otterDrive:artifact"(params: { id: string; folderId?: string }): DriveArtifact;
  "otterDrive:versions"(params: { id: string; folderId?: string }): DriveVersion[];
  "otterDrive:preview"(params: { id: string; folderId?: string; version?: number }): DrivePreview;
  "otterDrive:prefetch"(params: { folderId: string }): void;
  "otterDrive:stream"(params: { id: string; folderId?: string; version?: number }): {
    url: string;
    headers: Record<string, string>;
  };
  "otterDrive:rename"(params: {
    id: string;
    folderId: string | undefined;
    title: string;
  }): DriveArtifact;
  "otterDrive:setArchived"(params: {
    id: string;
    folderId: string | undefined;
    archived: boolean;
  }): void;
  "otterDrive:thumbnail"(params: { id: string; folderId?: string }): string | null;
  "otterDrive:download"(params: {
    id: string;
    folderId: string | undefined;
    version?: number;
  }): boolean;
  "otterDrive:uploadVersion"(params: {
    id: string;
    folderId: string | undefined;
  }): DriveArtifact | null;
  "otterDrive:move"(params: {
    id: string;
    folderId: string | undefined;
    destination: string;
  }): DriveArtifact;
  "otterDrive:deletePermanently"(params: { id: string; folderId: string | undefined }): void;
  "otterDrive:createFolder"(params: { folderId: string; name: string }): { id: string };
  "otterDrive:updateFolder"(
    params: { folderId: string } & { name?: string; parentId?: string },
  ): void;
  "otterDrive:deleteFolder"(params: { folderId: string }): void;
  "otterDrive:sharing"(params: ShareTarget): Sharing;
  "otterDrive:sharePeople"(
    params: ShareTarget & { emails: string[]; role: ShareRole; notify: boolean; message?: string },
  ): SharingResponse;
  "otterDrive:setShareRole"(
    params: { entryId: string; role: ShareRole | null } & ShareTarget,
  ): { data: Sharing } | null;
  "otterDrive:setShareLink"(params: { role: ShareRole | null } & ShareTarget): { data: Sharing };
  "otterDrive:people"(params: { query: string }): DrivePerson[];
  "otterDrive:me"(): { userId: string };
  "otterDrive:resolveLink"(params: {
    href: string;
  }): { location: string; item: string | null } | null;
  "otterDrive:createDrive"(params: { name: string }): { id: string };
  "otterDrive:renameDrive"(params: { driveId: string; name: string }): void;
  "otterDrive:deleteDrive"(params: { driveId: string }): void;
  "otterDrive:driveMembers"(params: { driveId: string }): DriveMember[];
  "otterDrive:transferDrive"(params: { driveId: string; userId: string }): void;
  "otterDrive:storage"(params: { driveId: string }): DriveStorage;
  "otterDrive:changeStorage"(params: { driveId: string } & StorageChange): unknown;
  "otterDrive:apiKeys"(): ApiKey[];
  "otterDrive:createApiKey"(params: { name: string }): { key: string };
  "otterDrive:revokeApiKey"(params: { keyId: string }): void;
  "otterDrive:saveEdit"(params: {
    id: string;
    folderId: string | undefined;
    edit: { text: string } | { sheets: { name: string; rows: string[][] }[] };
    source: { version: number; count: number };
  }): DriveArtifact;
  "otterDrive:promoteVersion"(params: {
    id: string;
    folderId: string | undefined;
    version: number;
  }): DriveArtifact;
  "otterDrive:uploadPicked"(params: { folderId: string }): DriveArtifact[];
  "otterDrive:uploadBytes"(
    params: { folderId: string } & { name: string; type: string; base64: string },
  ): DriveArtifact;
  "otterDrive:publish"(params: {
    folderId: string;
    accountId: string;
    messageId: string;
    attachmentId?: string;
    title: string;
  }): DriveArtifact;
}

import type { Calls } from "@otter/contracts/rpc/schema";
import type { Drive } from "@otter/contracts/rpc/drive";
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

export type DriveCalls = Calls<typeof Drive>;

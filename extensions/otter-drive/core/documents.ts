import { type Artifact, type ArtifactVersion } from "@otter/contracts/drive";
import type { DriveArtifact, DriveVersion } from "../shared/operations.ts";

export const version = (v: ArtifactVersion): DriveVersion => ({
  number: v.number,
  label: v.label,
  entryPath: v.entryPath,
  createdAt: v.createdAt,
  createdBy: v.createdBy?.name ?? null,
  fileCount: v.fileCount,
  byteSize: v.byteSize,
});

export const artifact = (a: Artifact): DriveArtifact => ({
  id: a.id,
  folderId: a.folderId ?? a.organizationId ?? "",
  role: a.role ?? null,
  shared: a.shared === true,
  slug: a.slug,
  title: a.title,
  description: a.description,
  updatedAt: a.updatedAt,
  archived: a.archivedAt !== null,
  url: a.url,
  thumbnailUrl: a.thumbnailUrl ?? null,
  versionCount: a.versionCount,
  current: a.currentVersion ? version(a.currentVersion) : null,
});

export const ref = (id: string) => encodeURIComponent(id);

import { driveApi, type DriveArtifact } from "@otter/extension-otter-drive/shared/api";
import { kindOf, previewQuery, streamQuery } from "@otter/extension-otter-drive/shared/documents";

export type DocumentRef = { owner: string; id: string; folderId?: string };
export type VersionRef = DocumentRef & { version: number };

export function artifactQuery({ owner, id, folderId }: DocumentRef) {
  return {
    queryKey: ["otter-drive", "artifact", id, owner, folderId],
    queryFn: () => driveApi.artifact(id, folderId),
    retry: false,
  };
}

export function versionsQuery({ owner, id, folderId }: DocumentRef) {
  return {
    queryKey: ["otter-drive", "versions", id, owner, folderId],
    queryFn: () => driveApi.versions(id, folderId),
    retry: false,
  };
}

export function thumbnailQuery(owner: string | null, artifact: DriveArtifact) {
  const { id, folderId, current, updatedAt } = artifact;
  // Signed URLs rotate even when the picture is unchanged.
  const queryKey = ["otter-drive", "thumbnail", id, owner, folderId, current?.number ?? updatedAt];
  return {
    queryKey,
    queryFn: () => driveApi.thumbnail(id, folderId || undefined),
    retry: false,
    staleTime: 4 * 60_000,
  };
}

export function documentPreview({ owner, id, folderId, version }: VersionRef) {
  const query = previewQuery(id, folderId, version);
  return { ...query, queryKey: [...query.queryKey, owner, folderId] };
}

export function documentStream({ owner, id, folderId, version }: VersionRef) {
  const query = streamQuery(id, folderId, version);
  return { ...query, queryKey: [...query.queryKey, owner, folderId] };
}

export function previewTarget(ref: DocumentRef, artifact: DriveArtifact, selected: number | null) {
  const current = artifact.current?.number;
  const version = selected ?? current;
  if (version === undefined) return null;
  return {
    target: { ...ref, version },
    video: version === current && kindOf(artifact) === "videos",
  };
}

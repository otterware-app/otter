import type { Artifact, Folder, SharedItem } from "@otter/contracts/drive";

export const folder = (
  id: string,
  parentId: string | null,
  kind: Folder["kind"] = parentId ? "folder" : "shared",
): Folder => ({
  id,
  name: id,
  slug: id,
  parentId,
  kind,
  ownerUserId: "owner",
  role: "owner",
});

export function artifact(overrides: Partial<Artifact> & { entryPath?: string }): Artifact {
  const { entryPath = "index.html", ...rest } = overrides;
  return {
    id: rest.slug ?? "doc",
    folderId: "org",
    ownerUserId: null,
    slug: "doc",
    title: "Doc",
    description: "",
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
    archivedAt: null,
    currentVersion: {
      id: "v1",
      number: 1,
      label: "",
      entryPath,
      createdAt: "2026-09-01T00:00:00.000Z",
      createdBy: null,
      fileCount: 1,
      byteSize: 1,
      contentHash: "hash",
    },
    versionCount: 1,
    url: "https://example.com",
    ...rest,
  };
}

export function sharedItem(
  target: Artifact | Folder,
  folderSlug: string,
  sharedAt = "2026-09-01",
): SharedItem {
  return {
    ...("folderId" in target
      ? { type: "artifact" as const, artifact: target }
      : { type: "folder" as const, folder: target }),
    folderSlug,
    sharedAt,
    sharedBy: null,
    owner: { userId: "owner", name: null, email: "owner@example.com", image: null },
    role: "viewer",
  };
}

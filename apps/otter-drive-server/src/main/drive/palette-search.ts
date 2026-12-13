import type { Artifact, Folder, SharedItem } from "@otter/contracts/drive";
import { rankMatches } from "@otter/shared/palette-search";

function documentMatch(artifact: Artifact, folderSlug: string, path: string) {
  return {
    artifact,
    folderSlug,
    title: artifact.title,
    description: `${path} · ${artifact.description || artifact.slug}`,
    keywords: `${artifact.slug} ${path}`,
  };
}

export function paletteDocuments(
  folders: { folder: Folder; path: string; documents: Artifact[] }[],
  shared: SharedItem[],
  currentFolder: Folder | null,
  query: string,
) {
  if (!query.trim()) {
    const current = folders.find(({ folder }) => folder.id === currentFolder?.id);
    if (!current) return [];
    return current.documents
      .slice()
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .slice(0, 5)
      .map((artifact) => documentMatch(artifact, current.folder.slug, current.path));
  }

  const candidates = folders.flatMap(({ folder, path, documents }) =>
    documents.map((artifact) => documentMatch(artifact, folder.slug, path)),
  );
  const reachable = new Set(folders.map(({ folder }) => folder.id));
  for (const { artifact, folderSlug } of shared) {
    if (artifact && !reachable.has(artifact.folderId))
      candidates.push(documentMatch(artifact, folderSlug, "Shared with me"));
  }
  return rankMatches(candidates, query).slice(0, 12);
}

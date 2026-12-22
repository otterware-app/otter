import * as S from "effect/Schema";
import { queryOptions } from "@tanstack/react-query";
import { artifactBootstrapResponseSchema } from "@otter/contracts/drive";
import { api } from "./api";
import { sessionReader, writeSessionCache } from "./session-cache";

const readSessionCache = sessionReader(artifactBootstrapResponseSchema.fields.data);
const readArtifactBootstrapResponse = S.decodeUnknownSync(artifactBootstrapResponseSchema);

/**
 * A document, its versions and a preview grant. `reference` is its slug in
 * `folderId`, or its id when `folderId` is undefined: a document shared with
 * you on its own, outside your folders, is opened by id.
 */
export function artifactBootstrapQuery(
  folderId: string | undefined,
  reference: string,
  version?: number,
) {
  const slug = reference;
  const storageKey = `otterdrive:artifact:${folderId ?? "shared"}:${slug}:${version ?? "current"}`;
  const stored = readSessionCache(storageKey, 4 * 60_000);
  return queryOptions({
    queryKey: ["artifact-bootstrap", folderId ?? "shared", slug, version ?? "current"],
    queryFn: async () => {
      const query = version ? `?version=${version}` : "";
      const result = readArtifactBootstrapResponse(
        await api(`/api/v1/artifacts/${encodeURIComponent(slug)}/bootstrap${query}`, {
          folderId,
        }),
      );
      return writeSessionCache(storageKey, result.data);
    },
    ...(stored ? { initialData: stored.value, initialDataUpdatedAt: stored.savedAt } : {}),
    staleTime: 4 * 60_000,
  });
}

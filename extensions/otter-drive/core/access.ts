import * as Effect from "effect/Effect";
import { attempt } from "@otter/core/extension-kit";
import { type ApiSuccess, type Artifact, type ArtifactVersion } from "@otter/contracts/drive";
import type { DriveArtifact, DriveVersion } from "../shared/operations.ts";
import { assertCurrent, type Session, signedIn, API } from "./account.ts";
import { request } from "./transport.ts";
import { ref, artifact, version } from "./documents.ts";
import { allFolders, refusal } from "./folders.ts";

/**
 * A document, when its own folder is in a drive that's on. Drive finds a
 * document by id anywhere you can reach, so the folder the caller names is
 * only a hint: the check is on where the document is. Gives the folder to
 * name in later calls (none for a document shared with you on its own).
 */
export async function documentAccess(
  id: string,
  hint: string | undefined,
): Promise<{ auth: Session; folder: string | undefined; raw: Artifact }> {
  const auth = await signedIn();
  const lookup = auth.cache.documents.get(
    id,
    attempt(
      async () =>
        (await request<ApiSuccess<Artifact>>(`${API}/artifacts/${ref(id)}`, {}, auth, hint)).data,
    ),
  );
  const [raw, list] = await Effect.runPromise(
    Effect.all([lookup, attempt(() => allFolders(auth))], { concurrency: 2 }),
  );
  assertCurrent(auth);
  const home = raw.folderId ?? raw.organizationId;
  const refused = refusal(home ? list : [], auth, home);
  if (refused) throw new Error(refused);
  return { auth, folder: list.some((f) => f.id === home) ? home : undefined, raw };
}

export async function getArtifact(id: string, folderId?: string): Promise<DriveArtifact> {
  return artifact((await documentAccess(id, folderId)).raw);
}

export async function versions(id: string, folderId?: string): Promise<DriveVersion[]> {
  const { auth, folder } = await documentAccess(id, folderId);
  const result = await request<ApiSuccess<ArtifactVersion[]>>(
    `${API}/artifacts/${ref(id)}/versions`,
    {},
    auth,
    folder,
  );
  return result.data.map(version);
}

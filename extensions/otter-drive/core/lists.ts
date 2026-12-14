import { getOtterUser } from "@otter/core/extension-kit";
import {
  type ApiSuccess,
  type Artifact,
  type ArtifactListResponse,
  type SharedItem,
} from "@otter/contracts/drive";
import type { DriveArtifact, DriveFolder } from "../shared/operations.ts";
import * as local from "./local.ts";
import { seen, type DriveCache } from "./cache.ts";
import { reachable, allFolders, driveOf, refusal } from "./folders.ts";
import { request } from "./transport.ts";
import { assertCurrent, API, type Session, readHidden } from "./account.ts";
import { artifact } from "./documents.ts";

// A signed thumbnail URL lasts only minutes. Only live listings supply grants.
function withoutGrants(list: DriveArtifact[]) {
  return list.map((a) => (a.thumbnailUrl ? { ...a, thumbnailUrl: null } : a));
}

function remember(cache: DriveCache, list: DriveArtifact[]): DriveArtifact[] {
  for (const a of list) {
    if (a.thumbnailUrl) cache.thumbnails.set(a.id, a.thumbnailUrl);
    else cache.thumbnails.delete(a.id);
  }
  return list;
}

export async function artifacts(folderId: string, archived = false): Promise<DriveArtifact[]> {
  const auth = await reachable(folderId);
  const list: Artifact[] = [];
  let cursor: string | null = null;
  const visited = new Set<string>();
  do {
    const query = new URLSearchParams({ limit: "100", preview: "true" });
    if (archived) query.set("archived", "only");
    if (cursor) query.set("cursor", cursor);
    const page = await request<ArtifactListResponse>(
      `${API}/artifacts?${query}`,
      {},
      auth,
      folderId,
    );
    list.push(...page.data);
    cursor = page.pagination.nextCursor;
    if (cursor) {
      if (visited.has(cursor)) throw new Error("Otter Drive repeated a page.");
      visited.add(cursor);
    }
  } while (cursor && list.length < 500);
  assertCurrent(auth);
  seen(auth.cache, list);
  const documents = list.map(artifact);
  if (!archived) {
    local.saveList(auth.user, `artifacts\n${folderId}`, withoutGrants(documents));
    auth.cache.lastListed.set(folderId, documents);
  }
  return remember(auth.cache, documents);
}

export async function sharedWithMe(): Promise<DriveArtifact[]> {
  const auth = await reachable(undefined);
  const result = await request<ApiSuccess<SharedItem[]>>(`${API}/shared`, {}, auth);
  const raws = result.data.flatMap((item) =>
    item.type === "artifact" && item.artifact ? [item.artifact] : [],
  );
  assertCurrent(auth);
  seen(auth.cache, raws);
  const documents = raws.map(artifact);
  local.saveList(auth.user, "shared", withoutGrants(documents));
  return remember(auth.cache, sharedShown(await allFolders(auth), auth, documents));
}

/** A document in a folder you can reach follows that folder's drive: off, it's left out. */
function sharedShown(
  list: DriveFolder[],
  auth: Pick<Session, "hidden">,
  documents: DriveArtifact[],
) {
  const hidden = new Set(auth.hidden ?? []);
  return documents.filter((a) => {
    const folder = list.find((f) => f.id === a.folderId);
    return !folder || !hidden.has(driveOf(list, folder).id);
  });
}

export async function saved(
  what: "folders" | "artifacts" | "shared",
  folderId?: string,
): Promise<{ at: number; data: DriveFolder[] | DriveArtifact[] } | null> {
  // From disk alone, with no session: they show before anything is asked of Drive or the relay.
  const user = getOtterUser()?.id;
  if (!user) return null;
  const auth = { hidden: await readHidden() };
  const folders = await local.savedList<DriveFolder[]>(user, "folders");
  if (getOtterUser()?.id !== user) return null;
  const list = folders?.data ?? [];
  if (what === "folders") {
    if (!folders) return null;
    const hidden = new Set(auth.hidden ?? []);
    return { at: folders.at, data: list.filter((f) => !hidden.has(driveOf(list, f).id)) };
  }
  if (what === "artifacts" && !folderId) return null;
  if (refusal(list, auth, what === "artifacts" ? folderId : undefined)) return null;
  const documents = await local.savedList<DriveArtifact[]>(
    user,
    what === "artifacts" ? `artifacts\n${folderId}` : "shared",
  );
  if (!documents || getOtterUser()?.id !== user) return null;
  return {
    at: documents.at,
    data: withoutGrants(
      what === "shared" ? sharedShown(list, auth, documents.data) : documents.data,
    ),
  };
}

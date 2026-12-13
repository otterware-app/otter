import {
  DEFAULT_API_URL,
  type AcceptLinkResponse,
  type ApiSuccess,
  type Artifact,
  type SharedItem,
} from "@otter/contracts/drive";
import { signedIn, SHARED, API } from "./account.ts";
import { documentAccess } from "./access.ts";
import { allFolders, reachable } from "./folders.ts";
import { request } from "./transport.ts";
import { ref } from "./documents.ts";
import { forget } from "./cache.ts";

/**
 * Where a Drive link goes in the workspace: a shared link (`/s/<token>`, which
 * adds what it shares to Shared with me), a document's page, or a folder.
 * Null for any other page, or one in a drive that's off.
 */
export async function resolveLink(
  href: string,
): Promise<{ location: string; item: string | null } | null> {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.origin !== DEFAULT_API_URL) return null;
  const auth = await signedIn();
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  // Opened by its id, which reaches it anywhere (and checks its drive is on).
  const byId = async (id: string) => {
    const found = await documentAccess(id, undefined);
    return { location: found.folder ?? SHARED, item: id };
  };
  // A slug names a document only within its folder: in one you can reach, ask
  // there; a document shared with you on its own is found in Shared with me.
  const bySlug = async (slug: string, where: { folderId?: string; folderSlug?: string }) => {
    const folder = (await allFolders(auth)).find((f) =>
      where.folderId ? f.id === where.folderId : f.slug === where.folderSlug,
    );
    if (folder) {
      await reachable(folder.id);
      const found = await request<ApiSuccess<Artifact>>(
        `${API}/artifacts/${ref(slug)}`,
        {},
        auth,
        folder.id,
      );
      return byId(found.data.id);
    }
    const shared = await request<ApiSuccess<SharedItem[]>>(`${API}/shared`, {}, auth);
    const item = shared.data.find(
      (i) =>
        i.artifact?.slug === slug &&
        (where.folderId
          ? (i.artifact.folderId ?? i.artifact.organizationId) === where.folderId
          : i.folderSlug === where.folderSlug),
    );
    return item?.artifact ? byId(item.artifact.id) : null;
  };
  try {
    if (parts[0] === "s" && parts[1]) {
      const opened = await request<AcceptLinkResponse>(
        `${API}/links/${ref(parts[1])}`,
        { method: "POST" },
        auth,
      );
      forget();
      const { type, folderId, slug } = opened.data;
      if (type === "artifact" && slug) return await bySlug(slug, { folderId });
      await reachable(folderId);
      return { location: folderId, item: null };
    }
    if (parts[1] === "a" && parts[2]) return await bySlug(parts[2], { folderSlug: parts[0] });
    const folderId = url.searchParams.get("folder");
    if (parts[0] === "home" && folderId) {
      await reachable(folderId);
      return { location: folderId, item: null };
    }
  } catch {
    return null;
  }
  return null;
}

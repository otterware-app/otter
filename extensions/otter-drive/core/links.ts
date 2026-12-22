import * as Effect from "effect/Effect";
import { evaluate } from "@otter/core/extension-kit";
import { DEFAULT_API_URL } from "@otter/contracts/drive";
import * as answers from "./answers.ts";
import { signedIn, SHARED, API, type Session } from "./account.ts";
import { documentAccess } from "./access.ts";
import { allFolders, reachable } from "./folders.ts";
import { ask } from "./transport.ts";
import { ref } from "./documents.ts";
import { forget } from "./cache.ts";

// Opened by its id, which reaches it anywhere (and checks its drive is on).
const byId = (id: string) =>
  Effect.map(documentAccess(id, undefined), ({ folder }) => ({
    location: folder ?? SHARED,
    item: id,
  }));

const inFolder = (folderId: string) =>
  Effect.as(reachable(folderId), { location: folderId, item: null });

// A slug names a document only within its folder: in one you can reach, ask
// there; a document shared with you on its own is found in Shared with me.
const bySlug = Effect.fnUntraced(function* (
  auth: Session,
  slug: string,
  where: { folderId?: string; folderSlug?: string },
) {
  const folder = (yield* allFolders(auth)).find((f) =>
    where.folderId ? f.id === where.folderId : f.slug === where.folderSlug,
  );
  if (folder) {
    yield* reachable(folder.id);
    const found = yield* ask(answers.readArtifact, `${API}/artifacts/${ref(slug)}`, {
      auth,
      folder: folder.id,
    });
    return yield* byId(found.data.id);
  }
  const shared = yield* ask(answers.readShared, `${API}/shared`, { auth });
  const item = shared.data.find(
    (i) =>
      i.artifact?.slug === slug &&
      (where.folderId
        ? (i.artifact.folderId || i.artifact.organizationId) === where.folderId
        : i.folderSlug === where.folderSlug),
  );
  return item?.artifact ? yield* byId(item.artifact.id) : null;
});

/**
 * Where a Drive link goes in the workspace: a shared link (`/s/<token>`, which
 * adds what it shares to Shared with me), a document's page, or a folder.
 * Null for any other page, or one in a drive that's off.
 */
export const resolveLink = Effect.fnUntraced(function* (href: string) {
  const url = yield* evaluate(() => new URL(href)).pipe(Effect.catch(() => Effect.succeed(null)));
  if (url?.origin !== DEFAULT_API_URL) return null;
  const auth = yield* signedIn;
  const parts = yield* evaluate(() =>
    url.pathname.split("/").filter(Boolean).map(decodeURIComponent),
  );
  const place = Effect.gen(function* () {
    if (parts[0] === "s" && parts[1]) {
      const opened = yield* ask(answers.readLink, `${API}/links/${ref(parts[1])}`, {
        init: { method: "POST" },
        auth,
      });
      forget();
      const { type, folderId, slug } = opened.data;
      if (type === "artifact" && slug) return yield* bySlug(auth, slug, { folderId });
      return yield* inFolder(folderId);
    }
    if (parts[1] === "a" && parts[2])
      return yield* bySlug(auth, parts[2], { folderSlug: parts[0] });
    const folderId = url.searchParams.get("folder");
    if (parts[0] === "home" && folderId) return yield* inFolder(folderId);
    return null;
  });
  return yield* place.pipe(Effect.catch(() => Effect.succeed(null)));
});

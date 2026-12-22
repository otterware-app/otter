import type { SqlError } from "effect/sql/SqlError";
import { D1Client } from "@effect/sql-d1/D1Client";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { decodeFirst } from "./database";
import { folderAccessOrNull, type AccessRole } from "./folders";

const RankRow = S.Struct({ rank: S.NullOr(S.Number) });
const OpensRow = S.Struct({ opens: S.Number });

/**
 * Access to documents. A folder's access comes from its drive (owning it or
 * being a member) or from sharing on the folder or one above it; see
 * `folderAccess`. A document adds its own sharing on top.
 */

const RANK: Record<AccessRole, number> = { viewer: 1, editor: 2, owner: 3 };

export function roleRank(role: AccessRole | null | undefined): number {
  return role ? RANK[role] : 0;
}

/** The stronger of two roles; null is no access. */
export function strongerRole(left: AccessRole | null, right: AccessRole | null): AccessRole | null {
  return roleRank(right) > roleRank(left) ? right : left;
}

/** The role a document's own sharing gives you. */
export const artifactShareRole = Effect.fnUntraced(function* (
  userId: string,
  artifactId: string,
): Effect.fn.Return<"editor" | "viewer" | null, Error | SqlError, D1Client> {
  const sql = yield* D1Client;

  const row = yield* sql`SELECT max(CASE role WHEN 'editor' THEN 2 ELSE 1 END) AS rank
       FROM share WHERE artifact_id = ${artifactId} AND user_id = ${userId}`.pipe(
    decodeFirst(RankRow),
  );
  return row?.rank === 2 ? "editor" : row?.rank === 1 ? "viewer" : null;
});

/**
 * Your access to a document: through its folder, or the document being
 * shared with you, whichever is stronger. Pass `folderRole` when it is
 * already known. API keys scoped to a folder only reach documents inside it.
 */
export const artifactAccess = Effect.fnUntraced(function* (
  principal: { userId: string; keyScopeId?: string | null | undefined },
  artifact: { id: string; folder_id: string },
  folderRole?: AccessRole | null,
): Effect.fn.Return<AccessRole | null, Error | SqlError, D1Client> {
  const viaFolder =
    folderRole !== undefined
      ? folderRole
      : ((yield* folderAccessOrNull(principal.userId, artifact.folder_id, principal.keyScopeId))
          ?.role ?? null);
  if (principal.keyScopeId) return viaFolder;
  return strongerRole(viaFolder, yield* artifactShareRole(principal.userId, artifact.id));
});

/**
 * Whether a link opens a document to anyone holding it: the document's own
 * link, or one on its folder or a folder above. Only published documents
 * outside the archive.
 */
export const linkOpensDocument = Effect.fnUntraced(function* (
  linkId: string,
  artifactId: string,
): Effect.fn.Return<boolean, Error | SqlError, D1Client> {
  const sql = yield* D1Client;

  const row = yield* sql`WITH RECURSIVE chain(id) AS (
       SELECT folder_id FROM artifact WHERE id = ${artifactId}
       UNION ALL SELECT f.parent_id FROM chain c JOIN folder f ON f.id = c.id
        WHERE f.parent_id IS NOT NULL
     )
     SELECT 1 AS opens FROM share_link l JOIN artifact a ON a.id = ${artifactId}
      WHERE l.id = ${linkId} AND a.state = 'published' AND a.archived_at IS NULL
        AND (l.artifact_id = a.id OR l.folder_id IN (SELECT id FROM chain))`.pipe(
    decodeFirst(OpensRow),
  );
  return Boolean(row);
});

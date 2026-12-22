import { D1Client } from "@effect/sql-d1/D1Client";
import * as S from "effect/Schema";
import { evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { acceptLinkResponseSchema, shareLinkInputSchema } from "@otter/contracts/drive";
import { decodeFirst } from "../database";
import { artifactAccess, roleRank } from "../access";
import { folderSlug, ArtifactRow } from "../artifacts/records";
import { folderAccessOrNull, type AccessRole } from "../folders";
import { HttpError, json, requestBody } from "../http";
import type { AuthenticatedActor } from "../types";
import { assertCanShare, audit, type SharingChange } from "./permissions";
import { resourceColumn } from "./target";

const ShareLinkRow = S.Struct({
  id: S.String,
  folder_id: S.NullOr(S.String),
  artifact_id: S.NullOr(S.String),
  role: S.Literals(["editor", "viewer"]),
  created_by_user_id: S.NullOr(S.String),
});
const EmailRow = S.Struct({ email: S.String });

const readAcceptLinkResponse = S.decodeUnknownEffect(acceptLinkResponseSchema, { errors: "all" });
const readShareLinkInput = requestBody(shareLinkInputSchema);

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

export const changeLink = Effect.fnUntraced(function* (request: Request, change: SharingChange) {
  const sql = yield* D1Client;

  const { actor, target } = change;
  yield* evaluate(() => assertCanShare(change));
  if (target.isDrive)
    return yield* Effect.fail(
      new HttpError(
        400,
        "drive_link",
        "Share a drive by adding members. Links share its folders and documents.",
      ),
    );
  const column = resourceColumn(target);
  if (request.method === "DELETE") {
    // Everyone who joined through the link loses access with it.
    yield* sql`DELETE FROM share_link WHERE ${sql(column)} = ${target.id}`;
    yield* audit(change, "link.disabled", {});
    return;
  }
  const { role } = yield* readShareLinkInput(request);
  yield* sql.batch([
    sql`INSERT INTO share_link
         (id, folder_id, artifact_id, token, role, created_by_user_id, created_at)
       VALUES (${crypto.randomUUID()}, ${target.type === "folder" ? target.id : null}, ${target.type === "artifact" ? target.id : null}, ${newToken()}, ${role}, ${actor.userId}, ${new Date().toISOString()})
       ON CONFLICT(${sql(column)}) WHERE ${sql(column)} IS NOT NULL
       DO UPDATE SET role = excluded.role`,
    sql`UPDATE share SET role = ${role}
        WHERE link_id = (SELECT id FROM share_link WHERE ${sql(column)} = ${target.id})`,
  ]);
  yield* audit(change, "link.enabled", { role });
});

/**
 * Opening a link (`/s/:token`) adds you to what it shares, unless you can
 * already open it with at least the link's role.
 */
export const acceptLink = Effect.fnUntraced(function* (actor: AuthenticatedActor, token: string) {
  const sql = yield* D1Client;

  if (actor.type !== "user")
    return yield* Effect.fail(new HttpError(403, "forbidden", "Sign in to open shared links."));
  const link = yield* sql`SELECT * FROM share_link WHERE token = ${token}`.pipe(
    decodeFirst(ShareLinkRow),
  );
  if (!link)
    return yield* Effect.fail(
      new HttpError(404, "link_not_found", "This link no longer works. Ask the owner for access."),
    );
  const user = yield* sql`SELECT email FROM user WHERE id = ${actor.userId}`.pipe(
    decodeFirst(EmailRow),
  );
  if (!user) return yield* Effect.fail(new HttpError(401, "unauthenticated", "Please log in."));
  let target: { folderId: string; slug: string | null };
  let current: AccessRole | null;
  if (link.folder_id) {
    target = { folderId: link.folder_id, slug: null };
    current = (yield* folderAccessOrNull(actor.userId!, link.folder_id))?.role ?? null;
  } else {
    const artifact =
      yield* sql`SELECT * FROM artifact WHERE id = ${link.artifact_id} AND state = 'published'`.pipe(
        decodeFirst(ArtifactRow),
      );
    if (!artifact)
      return yield* Effect.fail(new HttpError(404, "link_not_found", "This document was deleted."));
    target = { folderId: artifact.folder_id, slug: artifact.slug };
    current = yield* artifactAccess({ userId: actor.userId! }, artifact);
  }
  if (roleRank(current) < roleRank(link.role)) {
    const column = link.folder_id ? "folder_id" : "artifact_id";
    const now = new Date().toISOString();
    yield* sql`INSERT INTO share
         (id, folder_id, artifact_id, email, user_id, role, link_id,
          created_by_user_id, created_at, updated_at)
       VALUES (${crypto.randomUUID()}, ${link.folder_id}, ${link.artifact_id}, ${user.email.toLowerCase()}, ${actor.userId}, ${link.role}, ${link.id}, ${link.created_by_user_id}, ${now}, ${now})
       ON CONFLICT(${sql(column)}, email) WHERE ${sql(column)} IS NOT NULL
       DO UPDATE SET role = excluded.role, link_id = excluded.link_id,
         user_id = excluded.user_id, updated_at = excluded.updated_at
       -- Access someone was given by name is never changed by a link, so
       -- turning the link off can't leave them with more.
       WHERE share.link_id IS NOT NULL`;
  }
  return json(
    yield* readAcceptLinkResponse({
      data: {
        type: link.folder_id ? "folder" : "artifact",
        folderId: target.folderId,
        folderSlug: yield* folderSlug(target.folderId),
        slug: target.slug,
      },
    }),
  );
});

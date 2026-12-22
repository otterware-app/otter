import * as S from "effect/Schema";
import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import {
  acceptLinkResponseSchema,
  shareLinkInputSchema,
  type ShareRole,
} from "@otter/contracts/drive";
import { artifactAccess, roleRank } from "../access";
import { folderSlug, type ArtifactRow } from "../artifacts/records";
import { folderAccessOrNull, type AccessRole } from "../folders";
import { HttpError, json, requestBody } from "../http";
import type { AuthenticatedActor, Env } from "../types";
import { assertCanShare, audit, type SharingChange } from "./permissions";
import { resourceColumn } from "./target";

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
  const { env, actor, target } = change;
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
    yield* attempt(() =>
      env.DB.prepare(`DELETE FROM share_link WHERE ${column} = ?`).bind(target.id).run(),
    );
    yield* audit(change, "link.disabled", {});
    return;
  }
  const { role } = yield* readShareLinkInput(request);
  yield* attempt(() =>
    env.DB.batch([
      env.DB.prepare(
        `INSERT INTO share_link
         (id, folder_id, artifact_id, token, role, created_by_user_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(${column}) WHERE ${column} IS NOT NULL
       DO UPDATE SET role = excluded.role`,
      ).bind(
        crypto.randomUUID(),
        target.type === "folder" ? target.id : null,
        target.type === "artifact" ? target.id : null,
        newToken(),
        role,
        actor.userId,
        new Date().toISOString(),
      ),
      env.DB.prepare(
        `UPDATE share SET role = ?
        WHERE link_id = (SELECT id FROM share_link WHERE ${column} = ?)`,
      ).bind(role, target.id),
    ]),
  );
  yield* audit(change, "link.enabled", { role });
});

/**
 * Opening a link (`/s/:token`) adds you to what it shares, unless you can
 * already open it with at least the link's role.
 */
export const acceptLink = Effect.fnUntraced(function* (
  env: Env,
  actor: AuthenticatedActor,
  token: string,
) {
  if (actor.type !== "user")
    return yield* Effect.fail(new HttpError(403, "forbidden", "Sign in to open shared links."));
  const link = yield* attempt(() =>
    env.DB.prepare("SELECT * FROM share_link WHERE token = ?").bind(token).first<{
      id: string;
      folder_id: string | null;
      artifact_id: string | null;
      role: ShareRole;
      created_by_user_id: string | null;
    }>(),
  );
  if (!link)
    return yield* Effect.fail(
      new HttpError(404, "link_not_found", "This link no longer works. Ask the owner for access."),
    );
  const user = yield* attempt(() =>
    env.DB.prepare("SELECT email FROM user WHERE id = ?")
      .bind(actor.userId)
      .first<{ email: string }>(),
  );
  if (!user) return yield* Effect.fail(new HttpError(401, "unauthenticated", "Please log in."));
  let target: { folderId: string; slug: string | null };
  let current: AccessRole | null;
  if (link.folder_id) {
    target = { folderId: link.folder_id, slug: null };
    current = (yield* folderAccessOrNull(env, actor.userId!, link.folder_id))?.role ?? null;
  } else {
    const artifact = yield* attempt(() =>
      env.DB.prepare("SELECT * FROM artifact WHERE id = ? AND state = 'published'")
        .bind(link.artifact_id)
        .first<ArtifactRow>(),
    );
    if (!artifact)
      return yield* Effect.fail(new HttpError(404, "link_not_found", "This document was deleted."));
    target = { folderId: artifact.folder_id, slug: artifact.slug };
    current = yield* artifactAccess(env, { userId: actor.userId! }, artifact);
  }
  if (roleRank(current) < roleRank(link.role)) {
    const column = link.folder_id ? "folder_id" : "artifact_id";
    const now = new Date().toISOString();
    yield* attempt(() =>
      env.DB.prepare(
        `INSERT INTO share
         (id, folder_id, artifact_id, email, user_id, role, link_id,
          created_by_user_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(${column}, email) WHERE ${column} IS NOT NULL
       DO UPDATE SET role = excluded.role, link_id = excluded.link_id,
         user_id = excluded.user_id, updated_at = excluded.updated_at
       -- Access someone was given by name is never changed by a link, so
       -- turning the link off can't leave them with more.
       WHERE share.link_id IS NOT NULL`,
      )
        .bind(
          crypto.randomUUID(),
          link.folder_id,
          link.artifact_id,
          user.email.toLowerCase(),
          actor.userId,
          link.role,
          link.id,
          link.created_by_user_id,
          now,
          now,
        )
        .run(),
    );
  }
  return json(
    yield* readAcceptLinkResponse({
      data: {
        type: link.folder_id ? "folder" : "artifact",
        folderId: target.folderId,
        folderSlug: yield* folderSlug(env, target.folderId),
        slug: target.slug,
      },
    }),
  );
});

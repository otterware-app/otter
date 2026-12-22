import * as S from "effect/Schema";
import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { peopleResponseSchema, updateShareInputSchema, type Person } from "@otter/contracts/drive";
import { HttpError, json, requestBody } from "../http";
import type { AuthenticatedActor, Env } from "../types";
import { assertCanShare, audit, type SharingChange } from "./permissions";
import { resourceColumn } from "./target";

const readPeopleResponse = S.decodeUnknownSync(peopleResponseSchema, { errors: "all" });
const readUpdateShareInput = requestBody(updateShareInputSchema);

export interface PersonRow {
  user_id: string | null;
  email: string;
  name: string | null;
  image: string | null;
}

export function person(row: PersonRow): Person {
  return {
    userId: row.user_id,
    email: row.email,
    name: row.name,
    image: row.image,
  };
}

export const changePerson = Effect.fnUntraced(function* (
  request: Request,
  change: SharingChange,
  entryId: string,
) {
  const { env, actor, target, drive } = change;
  if (request.method === "DELETE") {
    // Leaving a share is self-service. Only the drive owner can change drive membership.
    const self = target.isDrive
      ? null
      : yield* attempt(() =>
          env.DB.prepare(
            `SELECT id FROM share WHERE id = ? AND ${resourceColumn(target)} = ?
             AND user_id = ?`,
          )
            .bind(entryId, target.id, actor.userId)
            .first(),
        );
    if (!self || actor.type !== "user") yield* evaluate(() => assertCanShare(change));
    const removed = target.isDrive
      ? yield* attempt(() =>
          env.DB.prepare("DELETE FROM drive_member WHERE id = ? AND drive_id = ?")
            .bind(entryId, drive.id)
            .run(),
        )
      : yield* attempt(() =>
          env.DB.prepare(`DELETE FROM share WHERE id = ? AND ${resourceColumn(target)} = ?`)
            .bind(entryId, target.id)
            .run(),
        );
    if (!removed.meta.changes)
      return yield* Effect.fail(
        new HttpError(404, "share_not_found", "That person has no access here."),
      );
    yield* audit(change, "share.removed", { entryId });
    return { removedSelf: Boolean(self) };
  }
  yield* evaluate(() => assertCanShare(change));
  const { role } = yield* readUpdateShareInput(request);
  const updated = target.isDrive
    ? yield* attempt(() =>
        env.DB.prepare("UPDATE drive_member SET role = ? WHERE id = ? AND drive_id = ?")
          .bind(role, entryId, drive.id)
          .run(),
      )
    : yield* attempt(() =>
        env.DB.prepare(
          `UPDATE share SET role = ?, link_id = NULL, updated_at = ?
          WHERE id = ? AND ${resourceColumn(target)} = ?`,
        )
          .bind(role, new Date().toISOString(), entryId, target.id)
          .run(),
      );
  if (!updated.meta.changes)
    return yield* Effect.fail(
      new HttpError(404, "share_not_found", "That person has no access here."),
    );
  yield* audit(change, "share.updated", { entryId, role });
  return { removedSelf: false };
});

/**
 * People to suggest in the share dialog: members of drives you share, the
 * people you have shared with, and the people who shared with you.
 */
export const suggestPeople = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
) {
  if (actor.keyScopeId) return json({ data: [] });
  const query = (new URL(request.url).searchParams.get("q") ?? "").trim().toLowerCase();
  const pattern = `%${query.replaceAll(/[%_\\]/g, (match) => `\\${match}`)}%`;
  const userId = actor.userId!;
  const result = yield* attempt(() =>
    env.DB.prepare(
      `WITH drives(id) AS (
       SELECT id FROM folder WHERE parent_id IS NULL AND owner_user_id = ?
       UNION SELECT drive_id FROM drive_member WHERE user_id = ?
     ), known(user_id, email) AS (
       SELECT m.user_id, m.email FROM drive_member m JOIN drives d ON d.id = m.drive_id
       UNION SELECT f.owner_user_id, NULL FROM folder f JOIN drives d ON d.id = f.id
       UNION SELECT s.user_id, s.email FROM share s WHERE s.created_by_user_id = ?
       UNION SELECT s.created_by_user_id, NULL FROM share s WHERE s.user_id = ?
     )
     SELECT DISTINCT u.id AS user_id, coalesce(u.email, k.email) AS email,
            u.name, u.image
       FROM known k LEFT JOIN user u ON u.id = k.user_id
      WHERE coalesce(u.email, k.email) IS NOT NULL
        AND (u.id IS NULL OR u.id != ?)
        AND (lower(coalesce(u.email, k.email)) LIKE ? ESCAPE '\\'
             OR lower(coalesce(u.name, '')) LIKE ? ESCAPE '\\')
      ORDER BY lower(coalesce(u.name, k.email))
      LIMIT 8`,
    )
      .bind(userId, userId, userId, userId, userId, pattern, pattern)
      .all<PersonRow>(),
  );
  return json(yield* evaluate(() => readPeopleResponse({ data: result.results.map(person) })));
});

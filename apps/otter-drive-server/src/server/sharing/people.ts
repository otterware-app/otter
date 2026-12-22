import { D1Client } from "@effect/sql-d1/D1Client";
import * as S from "effect/Schema";
import { evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { peopleResponseSchema, updateShareInputSchema, type Person } from "@otter/contracts/drive";
import { decodeFirst, decodeRows } from "../database";
import { HttpError, json, requestBody } from "../http";
import type { AuthenticatedActor } from "../types";
import { assertCanShare, audit, type SharingChange } from "./permissions";
import { resourceColumn } from "./target";

const IdRow = S.Struct({ id: S.String });

const readPeopleResponse = S.decodeUnknownSync(peopleResponseSchema, { errors: "all" });
const readUpdateShareInput = requestBody(updateShareInputSchema);

export const PersonRow = S.Struct({
  user_id: S.NullOr(S.String),
  email: S.String,
  name: S.NullOr(S.String),
  image: S.NullOr(S.String),
});
export type PersonRow = typeof PersonRow.Type;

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
  const sql = yield* D1Client;

  const { actor, target, drive } = change;
  if (request.method === "DELETE") {
    // Leaving a share is self-service. Only the drive owner can change drive membership.
    const self = target.isDrive
      ? null
      : yield* sql`SELECT id FROM share WHERE id = ${entryId} AND ${sql(resourceColumn(target))} = ${target.id}
             AND user_id = ${actor.userId}`.pipe(decodeFirst(IdRow));
    if (!self || actor.type !== "user") yield* evaluate(() => assertCanShare(change));
    const removed = target.isDrive
      ? yield* sql`DELETE FROM drive_member WHERE id = ${entryId} AND drive_id = ${drive.id} RETURNING id`
      : yield* sql`DELETE FROM share WHERE id = ${entryId} AND ${sql(resourceColumn(target))} = ${target.id} RETURNING id`;
    if (!removed.length)
      return yield* Effect.fail(
        new HttpError(404, "share_not_found", "That person has no access here."),
      );
    yield* audit(change, "share.removed", { entryId });
    return { removedSelf: Boolean(self) };
  }
  yield* evaluate(() => assertCanShare(change));
  const { role } = yield* readUpdateShareInput(request);
  const updated = target.isDrive
    ? yield* sql`UPDATE drive_member SET role = ${role} WHERE id = ${entryId} AND drive_id = ${drive.id} RETURNING id`
    : yield* sql`UPDATE share SET role = ${role}, link_id = NULL, updated_at = ${new Date().toISOString()}
          WHERE id = ${entryId} AND ${sql(resourceColumn(target))} = ${target.id} RETURNING id`;
  if (!updated.length)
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
  actor: AuthenticatedActor,
) {
  const sql = yield* D1Client;

  if (actor.keyScopeId) return json({ data: [] });
  const query = (new URL(request.url).searchParams.get("q") ?? "").trim().toLowerCase();
  const pattern = `%${query.replaceAll(/[%_\\]/g, (match) => `\\${match}`)}%`;
  const userId = actor.userId!;
  const result = yield* sql`WITH drives(id) AS (
       SELECT id FROM folder WHERE parent_id IS NULL AND owner_user_id = ${userId}
       UNION SELECT drive_id FROM drive_member WHERE user_id = ${userId}
     ), known(user_id, email) AS (
       SELECT m.user_id, m.email FROM drive_member m JOIN drives d ON d.id = m.drive_id
       UNION SELECT f.owner_user_id, NULL FROM folder f JOIN drives d ON d.id = f.id
       UNION SELECT s.user_id, s.email FROM share s WHERE s.created_by_user_id = ${userId}
       UNION SELECT s.created_by_user_id, NULL FROM share s WHERE s.user_id = ${userId}
     )
     SELECT DISTINCT u.id AS user_id, coalesce(u.email, k.email) AS email,
            u.name, u.image
       FROM known k LEFT JOIN user u ON u.id = k.user_id
      WHERE coalesce(u.email, k.email) IS NOT NULL
        AND (u.id IS NULL OR u.id != ${userId})
        AND (lower(coalesce(u.email, k.email)) LIKE ${pattern} ESCAPE '\\'
             OR lower(coalesce(u.name, '')) LIKE ${pattern} ESCAPE '\\')
      ORDER BY lower(coalesce(u.name, k.email))
      LIMIT 8`.pipe(decodeRows(PersonRow));
  return json(yield* evaluate(() => readPeopleResponse({ data: result.map(person) })));
});

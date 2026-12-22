import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import type { AccessEntry, Sharing, ShareRole } from "@otter/contracts/drive";
import type { FolderRow } from "../folders";
import { HttpError } from "../http";
import type { AuthenticatedActor, Env } from "../types";
import { person, type PersonRow } from "./people";
import { canShare } from "./permissions";
import { folderChain, folderName, placeholders, resourceColumn, type Target } from "./target";

interface UserRow {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
}

interface ShareRow extends PersonRow {
  id: string;
  role: ShareRole;
  link_id: string | null;
  folder_id: string | null;
}

type VisibleName = (folder: FolderRow) => string | null;

const readDrive = Effect.fnUntraced(function* (
  env: Env,
  actor: AuthenticatedActor,
  chain: FolderRow[],
) {
  const drive = chain.at(-1)!;
  const [owner, members, ownShares] = yield* Effect.all(
    [
      attempt(() =>
        env.DB.prepare("SELECT id, email, name, image FROM user WHERE id = ?")
          .bind(drive.owner_user_id)
          .first<UserRow>(),
      ),
      attempt(() =>
        env.DB.prepare(
          `SELECT m.id, m.email, m.role, m.user_id, NULL AS link_id,
              NULL AS folder_id, u.name, u.image
         FROM drive_member m LEFT JOIN user u ON u.id = m.user_id
        WHERE m.drive_id = ?
        ORDER BY lower(coalesce(u.name, m.email))`,
        )
          .bind(drive.id)
          .all<ShareRow>(),
      ),
      attempt(() =>
        env.DB.prepare(
          `SELECT folder_id FROM share
        WHERE user_id = ? AND folder_id IN (${placeholders(chain)})`,
        )
          .bind(actor.userId, ...chain.map((folder) => folder.id))
          .all<{ folder_id: string }>(),
      ),
    ],
    { concurrency: "unbounded" },
  );
  if (!owner)
    return yield* Effect.fail(new HttpError(404, "folder_not_found", "Folder not found."));

  // A share below a private folder grants no right to see that folder's name.
  const member =
    drive.owner_user_id === actor.userId ||
    members.results.some((row) => row.user_id === actor.userId);
  const shared = new Set(ownShares.results.map((row) => row.folder_id));
  const highest = chain.findLastIndex((folder) => shared.has(folder.id));
  const visible = new Set(
    (member ? chain : chain.slice(0, highest + 1)).map((folder) => folder.id),
  );
  const visibleName = (folder: FolderRow) => (visible.has(folder.id) ? folderName(folder) : null);
  return { drive, owner, members: members.results, visibleName };
});

function accessEntry(row: ShareRow, inheritedFrom: AccessEntry["inheritedFrom"]): AccessEntry {
  return {
    ...person(row),
    id: row.id,
    role: row.role,
    viaLink: row.link_id !== null,
    inheritedFrom,
  };
}

const readPeople = Effect.fnUntraced(function* (
  env: Env,
  target: Target,
  above: FolderRow[],
  visibleName: VisibleName,
) {
  const [direct, inherited] = yield* Effect.all(
    [
      attempt(() =>
        env.DB.prepare(
          `SELECT s.id, s.email, s.role, s.user_id, s.link_id, s.folder_id,
                u.name, u.image
           FROM share s LEFT JOIN user u ON u.id = s.user_id
          WHERE s.${resourceColumn(target)} = ?
          ORDER BY s.created_at, s.email`,
        )
          .bind(target.id)
          .all<ShareRow>(),
      ),
      above.length
        ? attempt(() =>
            env.DB.prepare(
              `SELECT s.id, s.email, s.role, s.user_id, s.link_id, s.folder_id,
                    u.name, u.image
               FROM share s LEFT JOIN user u ON u.id = s.user_id
              WHERE s.folder_id IN (${placeholders(above)})
              ORDER BY s.created_at, s.email`,
            )
              .bind(...above.map((folder) => folder.id))
              .all<ShareRow>(),
          )
        : Effect.succeed({ results: [] }),
    ],
    { concurrency: "unbounded" },
  );

  // List the closest grant for each email, even when a broader grant gives a stronger role.
  const entries = direct.results.map((row) => accessEntry(row, null));
  const listed = new Set(entries.map((entry) => entry.email));
  const byFolder = new Map<string, ShareRow[]>(above.map((folder) => [folder.id, []]));
  for (const row of inherited.results) {
    if (row.folder_id !== null) byFolder.get(row.folder_id)?.push(row);
  }
  for (const folder of above) {
    for (const row of byFolder.get(folder.id)!) {
      if (listed.has(row.email)) continue;
      listed.add(row.email);
      entries.push(
        accessEntry(row, { id: folder.id, name: visibleName(folder) ?? "a folder above" }),
      );
    }
  }
  return entries;
});

const readLinks = Effect.fnUntraced(function* (
  env: Env,
  target: Target,
  above: FolderRow[],
  visibleName: VisibleName,
) {
  const links = yield* attempt(() =>
    env.DB.prepare(
      `SELECT folder_id, artifact_id, token, role FROM share_link
      WHERE ${resourceColumn(target)} = ?${
        above.length ? ` OR folder_id IN (${placeholders(above)})` : ""
      }`,
    )
      .bind(target.id, ...above.map((folder) => folder.id))
      .all<{
        folder_id: string | null;
        artifact_id: string | null;
        token: string;
        role: ShareRole;
      }>(),
  );
  const own = links.results.find((link) => link[resourceColumn(target)] === target.id);
  const byFolder = new Map(links.results.map((link) => [link.folder_id, link]));
  const inherited = above.find((folder) => byFolder.has(folder.id));
  return {
    link:
      own && !target.isDrive
        ? {
            url: new URL(`/s/${own.token}`, env.APP_URL).toString(),
            role: own.role,
          }
        : null,
    inheritedLink: inherited
      ? {
          folderId: inherited.id,
          folderName: visibleName(inherited) ?? "a folder above",
          role: byFolder.get(inherited.id)!.role,
        }
      : null,
  };
});

export const describeSharing = Effect.fnUntraced(function* (
  env: Env,
  actor: AuthenticatedActor,
  target: Target,
): Effect.fn.Return<Sharing, Error | HttpError> {
  const chain = yield* folderChain(env, target.folderId);
  const { drive, owner, members, visibleName } = yield* readDrive(env, actor, chain);
  // A document inherits from its folder. A folder inherits from its parent.
  const scoped = actor.keyScopeId
    ? chain.slice(0, chain.findIndex((folder) => folder.id === actor.keyScopeId) + 1)
    : chain;
  const above = target.type === "folder" ? scoped.slice(1) : scoped;
  const people = target.isDrive
    ? members.map((row) => accessEntry(row, null))
    : yield* readPeople(env, target, above, visibleName);
  const sharer = canShare(actor, target, drive);
  return {
    resource: {
      type: target.type,
      id: target.id,
      name: target.name,
      folderKind: target.type === "folder" ? target.kind : null,
    },
    drive: {
      id: drive.id,
      name:
        visibleName(drive) ??
        (drive.kind === "shared" ? "its shared drive" : `${owner.name || owner.email}’s drive`),
      kind: drive.kind === "shared" ? "shared" : "personal",
      memberCount: drive.kind === "shared" ? members.length + 1 : 1,
    },
    owner: { userId: owner.id, email: owner.email, name: owner.name, image: owner.image },
    role: target.role,
    canShare: sharer,
    // Only sharers can see other link visitors.
    people: sharer
      ? people
      : people.filter((entry) => !entry.viaLink || entry.userId === actor.userId),
    ...(yield* readLinks(env, target, above, visibleName)),
  };
});

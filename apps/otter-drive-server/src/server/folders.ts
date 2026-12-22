import type { SqlError } from "effect/sql/SqlError";
import { D1Client } from "@effect/sql-d1/D1Client";
import * as S from "effect/Schema";
import { evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import {
  createFolderInputSchema,
  transferDriveInputSchema,
  updateFolderInputSchema,
  inviteDriveMemberInputSchema,
} from "@otter/contracts/drive";
import { decodeFirst, decodeRows } from "./database";
import { HttpError, json, requestBody } from "./http";
import type { AuthenticatedActor } from "./types";

const AccessRow = S.Struct({
  driveId: S.String,
  driveKind: S.Literals(["personal", "shared"]),
  ownerUserId: S.String,
  role: S.NullOr(S.Literals(["editor", "viewer", "owner"])),
  member: S.Number,
  inScope: S.Number,
});
const MemberRow = S.Struct({ user_id: S.String });
const IdRow = S.Struct({ id: S.String });
const BackendsHeldRow = S.Struct({ backends: S.Number, held: S.Number });
const DriveMemberRow = S.Struct({
  id: S.String,
  email: S.String,
  role: S.String,
  userId: S.NullOr(S.String),
});

const readTransferDriveInput = requestBody(transferDriveInputSchema);
const readInviteDriveMemberInput = requestBody(inviteDriveMemberInputSchema);
const readUpdateFolderInput = requestBody(updateFolderInputSchema);
const readCreateFolderInput = requestBody(createFolderInputSchema);

export const FolderRow = S.Struct({
  id: S.String,
  name: S.String,
  slug: S.String,
  owner_user_id: S.String,
  parent_id: S.NullOr(S.String),
  kind: S.Literals(["personal", "shared", "folder"]),
  created_at: S.String,
  updated_at: S.String,
});
export type FolderRow = typeof FolderRow.Type;
const ListedFolderRow = S.Struct({
  ...FolderRow.fields,
  access_rank: S.Number,
  is_shared: S.Number,
});

export const ensurePersonalDrive = Effect.fnUntraced(function* (userId: string) {
  const sql = yield* D1Client;

  yield* sql`INSERT OR IGNORE INTO folder (id,name,slug,owner_user_id,parent_id,kind,created_at,updated_at)
    VALUES (${`home_${userId}`}, 'My Drive', ${`home-${userId}`}, ${userId}, NULL, 'personal', ${new Date().toISOString()}, ${new Date().toISOString()})`;
});
export type AccessRole = "owner" | "editor" | "viewer";
export interface FolderAccess {
  driveId: string;
  driveKind: "personal" | "shared";
  ownerUserId: string;
  role: AccessRole;
  /** Owner or member of the drive, rather than shared into it. */
  member: boolean;
}
/**
 * Your access to a folder: owning its drive, being a member of it, or the
 * folder (or one above it) being shared with you. The strongest one wins.
 */
export const folderAccess = Effect.fnUntraced(function* (
  userId: string,
  id: string,
  keyScope?: string | null,
): Effect.fn.Return<FolderAccess, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const row = yield* sql`WITH RECURSIVE ancestors AS (
    SELECT * FROM folder WHERE id = ${id}
    UNION ALL SELECT f.* FROM folder f JOIN ancestors a ON f.id=a.parent_id
  ), shared AS (
    SELECT max(CASE s.role WHEN 'editor' THEN 2 ELSE 1 END) AS rank
    FROM share s JOIN ancestors x ON s.folder_id=x.id WHERE s.user_id=${userId}
  ) SELECT root.id AS driveId, root.kind AS driveKind,
    root.owner_user_id AS ownerUserId,
    CASE WHEN root.owner_user_id=${userId} THEN 'owner'
      WHEN m.role='editor' OR (SELECT rank FROM shared)=2 THEN 'editor'
      WHEN m.role='viewer' OR (SELECT rank FROM shared)=1 THEN 'viewer'
    END AS role,
    (root.owner_user_id=${userId} OR m.user_id IS NOT NULL) AS member,
    (SELECT count(*) FROM ancestors WHERE id=${keyScope ?? id}) AS inScope
    FROM ancestors root LEFT JOIN drive_member m ON m.drive_id=root.id AND m.user_id=${userId}
    WHERE root.parent_id IS NULL LIMIT 1`.pipe(decodeFirst(AccessRow));
  if (!row?.role || !row.inScope)
    return yield* Effect.fail(new HttpError(404, "folder_not_found", "Folder not found."));
  return {
    driveId: row.driveId,
    driveKind: row.driveKind,
    ownerUserId: row.ownerUserId,
    role: row.role,
    member: Boolean(row.member),
  };
});
/** `folderAccess`, or null when you have none. */
export const folderAccessOrNull = Effect.fnUntraced(function* (
  userId: string,
  id: string,
  keyScope?: string | null,
): Effect.fn.Return<FolderAccess | null, Error | SqlError | HttpError, D1Client> {
  return yield* folderAccess(userId, id, keyScope).pipe(
    Effect.catchTag("HttpError", (error) =>
      error.code === "folder_not_found" ? Effect.succeed(null) : Effect.fail(error),
    ),
  );
});

export function mapFolder(row: FolderRow, role: AccessRole, shared?: boolean) {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    parentId: row.parent_id,
    kind: row.kind,
    ownerUserId: row.owner_user_id,
    role,
    ...(shared === undefined ? {} : { shared }),
  };
}
const ROLE_BY_RANK = ["viewer", "viewer", "editor", "owner"] as const;
export const listFolders = Effect.fnUntraced(function* (actor: AuthenticatedActor) {
  const sql = yield* D1Client;

  // Your drives and everything in them, then folders shared with you and
  // everything in those. A folder reached both ways keeps the stronger role.
  const result = yield* sql`WITH RECURSIVE seeds(id, rank) AS (
    SELECT f.id, CASE WHEN f.owner_user_id=${actor.userId} THEN 3 WHEN m.role='editor' THEN 2 ELSE 1 END
    FROM folder f LEFT JOIN drive_member m ON m.drive_id=f.id AND m.user_id=${actor.userId}
    WHERE f.parent_id IS NULL AND (f.owner_user_id=${actor.userId} OR m.user_id IS NOT NULL)
    UNION ALL SELECT s.folder_id, CASE s.role WHEN 'editor' THEN 2 ELSE 1 END
    FROM share s WHERE s.user_id=${actor.userId} AND s.folder_id IS NOT NULL
  ), accessible(id, rank) AS (
    SELECT id, rank FROM seeds
    UNION ALL SELECT f.id, a.rank FROM folder f JOIN accessible a ON f.parent_id=a.id
  ) SELECT f.*, max(a.rank) AS access_rank,
    (EXISTS(SELECT 1 FROM share s WHERE s.folder_id=f.id)
      OR EXISTS(SELECT 1 FROM share_link l WHERE l.folder_id=f.id)) AS is_shared
    FROM accessible a JOIN folder f ON f.id=a.id GROUP BY f.id
    ORDER BY f.kind='personal' DESC, lower(f.name), f.id`.pipe(decodeRows(ListedFolderRow));
  let rows = result;
  if (actor.keyScopeId) {
    const allowed = new Set([actor.keyScopeId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const row of rows)
        if (row.parent_id && allowed.has(row.parent_id) && !allowed.has(row.id)) {
          allowed.add(row.id);
          changed = true;
        }
    }
    rows = rows.filter((row) => allowed.has(row.id));
  }
  return json({
    data: rows.map((row) => mapFolder(row, ROLE_BY_RANK[row.access_rank]!, Boolean(row.is_shared))),
  });
});
export const createFolder = Effect.fnUntraced(function* (
  request: Request,
  actor: AuthenticatedActor,
) {
  const sql = yield* D1Client;

  if (actor.type !== "user")
    return yield* Effect.fail(
      new HttpError(403, "forbidden", "Sign in to create folders or shared drives."),
    );
  const input = yield* readCreateFolderInput(request);
  const parent = input.parentId ? yield* folderAccess(actor.userId!, input.parentId) : null;
  if (parent && parent.role === "viewer")
    return yield* Effect.fail(
      new HttpError(403, "forbidden", "You need edit access to create a folder."),
    );
  if (!parent && input.kind !== "shared")
    return yield* Effect.fail(new HttpError(400, "parent_required", "Choose a parent folder."));
  const id = crypto.randomUUID(),
    now = new Date().toISOString();
  const slug = `${
    input.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "folder"
  }-${id.slice(0, 8)}`;
  yield* sql`INSERT INTO folder(id,name,slug,owner_user_id,parent_id,kind,created_at,updated_at) VALUES(${id},${input.name},${slug},${parent?.ownerUserId ?? actor.userId},${input.parentId ?? null},${parent ? "folder" : "shared"},${now},${now})`;
  return json(
    {
      data: {
        id,
        name: input.name,
        slug,
        parentId: input.parentId ?? null,
        kind: parent ? "folder" : "shared",
        ownerUserId: parent?.ownerUserId ?? actor.userId,
        role: parent?.role ?? "owner",
      },
    },
    { status: 201 },
  );
});
function assertMayUpdate(
  actor: AuthenticatedActor,
  role: string,
  row: FolderRow,
  input: { name?: string | undefined; parentId?: string | undefined },
) {
  const reorganizes = row.kind !== "folder" || input.parentId !== undefined;
  const mayUpdate =
    actor.type === "user" && (role === "owner" || (role === "editor" && !reorganizes));
  if (!mayUpdate)
    throw new HttpError(403, "forbidden", "Only the drive owner can reorganize folders.");
  if (row.kind === "personal" && input.name && input.name !== row.name)
    throw new HttpError(400, "personal_drive", "Your personal drive is always called My Drive.");
}

const assertCanMove = Effect.fnUntraced(function* (
  actor: AuthenticatedActor,
  { row, driveId }: { row: FolderRow; driveId: string },
  parentId: string,
) {
  const sql = yield* D1Client;

  if (row.kind !== "folder")
    return yield* Effect.fail(
      new HttpError(400, "drive_root", "A drive cannot be moved inside a folder."),
    );
  const destination = yield* folderAccess(actor.userId!, parentId);
  if (destination.driveId !== driveId)
    return yield* Effect.fail(
      new HttpError(
        400,
        "different_drive",
        "Move folders within the same drive. Move documents individually between drives.",
      ),
    );
  const cycle =
    yield* sql`WITH RECURSIVE subtree(id) AS (SELECT id FROM folder WHERE id=${row.id} UNION ALL SELECT f.id FROM folder f JOIN subtree s ON f.parent_id=s.id) SELECT id FROM subtree WHERE id=${parentId}`.pipe(
      decodeFirst(IdRow),
    );
  if (cycle)
    return yield* Effect.fail(
      new HttpError(400, "folder_cycle", "A folder cannot contain itself."),
    );
});

export const updateFolder = Effect.fnUntraced(function* (
  request: Request,
  actor: AuthenticatedActor,
  id: string,
) {
  const sql = yield* D1Client;

  const access = yield* folderAccess(actor.userId!, id, actor.keyScopeId);
  const input = yield* readUpdateFolderInput(request);
  const row = yield* sql`SELECT * FROM folder WHERE id=${id}`.pipe(decodeFirst(FolderRow));
  if (!row) return yield* Effect.fail(new HttpError(404, "not_found", "Folder not found."));
  yield* evaluate(() => assertMayUpdate(actor, access.role, row, input));
  if (input.parentId !== undefined)
    yield* assertCanMove(actor, { row, driveId: access.driveId }, input.parentId);
  const name = input.name ?? row.name;
  const parentId = input.parentId ?? row.parent_id;
  // Test the subtree in the same statement as the move, so concurrent moves
  // cannot create a cycle between the earlier validation and this write.
  const updated = yield* sql`WITH RECURSIVE descendants(id) AS (
    SELECT id FROM folder WHERE id=${id} UNION ALL SELECT f.id FROM folder f JOIN descendants d ON f.parent_id=d.id
  ) UPDATE folder SET name=${name},parent_id=${parentId},updated_at=${new Date().toISOString()} WHERE id=${id}
    AND (${parentId} IS NULL OR NOT EXISTS(SELECT 1 FROM descendants WHERE id=${parentId})) RETURNING id`;
  if (!updated.length)
    return yield* Effect.fail(
      new HttpError(
        409,
        "folder_cycle",
        "The destination changed. A folder cannot contain itself.",
      ),
    );
  return json({
    data: mapFolder({ ...row, name, parent_id: parentId }, access.role),
  });
});
export const deleteFolder = Effect.fnUntraced(function* (actor: AuthenticatedActor, id: string) {
  const sql = yield* D1Client;

  const access = yield* folderAccess(actor.userId!, id);
  if (actor.type !== "user" || access.role !== "owner")
    return yield* Effect.fail(
      new HttpError(403, "forbidden", "Only the drive owner can delete folders."),
    );
  // A drive's storage goes with it, unless documents moved to other drives
  // are still stored there.
  const storage = yield* sql`SELECT count(*) AS backends,
       (SELECT count(*) FROM artifact_file f JOIN storage_backend b ON b.id=f.storage_backend_id WHERE b.drive_id=${id})
       + (SELECT count(*) FROM artifact_version v JOIN storage_backend b ON b.id=v.preview_storage_backend_id WHERE b.drive_id=?1)
       AS held
     FROM storage_backend WHERE drive_id=?1`.pipe(decodeFirst(BackendsHeldRow));
  if (storage?.held)
    return yield* Effect.fail(
      new HttpError(
        409,
        "storage_in_use",
        "Documents moved out of this drive are still stored in its storage. Delete them first.",
      ),
    );
  const empty = sql`kind!='personal'
    AND NOT EXISTS(SELECT 1 FROM folder child WHERE child.parent_id=folder.id)
    AND NOT EXISTS(SELECT 1 FROM artifact a WHERE a.folder_id=folder.id)`;
  const [, , result] = yield* sql.batch([
    sql`UPDATE folder SET storage_backend_id=NULL WHERE id=${id} AND ${empty}`,
    sql`DELETE FROM storage_backend WHERE drive_id=${id}
       AND EXISTS(SELECT 1 FROM folder WHERE id=?1 AND ${empty})`,
    sql`DELETE FROM folder WHERE id=${id} AND ${empty} RETURNING id`,
  ]);
  if (!result.length)
    return yield* Effect.fail(
      new HttpError(
        409,
        "folder_not_empty",
        "Only empty folders and shared drives can be deleted. Your personal drive cannot be deleted here.",
      ),
    );
  return new Response(null, { status: 204 });
});
export const driveMembers = Effect.fnUntraced(function* (
  request: Request,
  actor: AuthenticatedActor,
  id: string,
  memberId?: string,
) {
  const sql = yield* D1Client;

  const access = yield* folderAccess(actor.userId!, id);
  const root = yield* sql`SELECT id FROM folder WHERE id=${id} AND kind='shared'`.pipe(
    decodeFirst(IdRow),
  );
  if (!root || actor.type !== "user" || access.role !== "owner")
    return yield* Effect.fail(
      new HttpError(403, "forbidden", "Only the shared drive owner can manage access."),
    );
  if (request.method === "GET") {
    const rows =
      yield* sql`SELECT id,email,role,user_id AS userId FROM drive_member WHERE drive_id=${id} ORDER BY email`.pipe(
        decodeRows(DriveMemberRow),
      );
    return json({ data: rows });
  }
  if (request.method === "DELETE" && memberId) {
    yield* sql`DELETE FROM drive_member WHERE id=${memberId} AND drive_id=${id}`;
    return new Response(null, { status: 204 });
  }
  const input = yield* readInviteDriveMemberInput(request);
  const email = input.email.toLowerCase();
  const user = yield* sql`SELECT id FROM user WHERE lower(email)=${email} AND emailVerified=1`.pipe(
    decodeFirst(IdRow),
  );
  if (user?.id === access.ownerUserId)
    return yield* Effect.fail(new HttpError(400, "owner", "This person already owns the drive."));
  yield* sql`INSERT INTO drive_member(id,drive_id,email,user_id,role,created_at) VALUES(${crypto.randomUUID()},${id},${email},${user?.id ?? null},${input.role},${new Date().toISOString()})
    ON CONFLICT(drive_id,email) DO UPDATE SET role=excluded.role`;
  return json({ data: { email, role: input.role } });
});

export const transferDrive = Effect.fnUntraced(function* (
  request: Request,
  actor: AuthenticatedActor,
  id: string,
) {
  const sql = yield* D1Client;

  const access = yield* folderAccess(actor.userId!, id);
  const root = yield* sql`SELECT * FROM folder WHERE id=${id} AND kind='shared'`.pipe(
    decodeFirst(FolderRow),
  );
  if (!root || actor.type !== "user" || access.role !== "owner")
    return yield* Effect.fail(
      new HttpError(403, "forbidden", "Only the shared drive owner can transfer ownership."),
    );
  const { userId } = yield* readTransferDriveInput(request);
  const member =
    yield* sql`SELECT user_id FROM drive_member WHERE drive_id=${id} AND user_id=${userId}`.pipe(
      decodeFirst(MemberRow),
    );
  if (!member || userId === actor.userId)
    return yield* Effect.fail(
      new HttpError(400, "invalid_owner", "Choose a collaborator who has signed in."),
    );
  const subtree = sql`WITH RECURSIVE tree(id) AS (SELECT id FROM folder WHERE id=${id} UNION ALL SELECT f.id FROM folder f JOIN tree t ON f.parent_id=t.id)`;
  yield* sql.batch([
    sql`INSERT OR IGNORE INTO drive_member(id,drive_id,email,user_id,role,created_at) SELECT ${crypto.randomUUID()},${id},lower(email),id,'editor',${new Date().toISOString()} FROM user WHERE id=${actor.userId}`,
    sql`${subtree} UPDATE folder SET owner_user_id=${userId} WHERE id IN (SELECT id FROM tree)`,
    sql`${subtree} UPDATE artifact SET owner_user_id=${userId} WHERE folder_id IN (SELECT id FROM tree)`,
    sql`DELETE FROM drive_member WHERE drive_id=${id} AND user_id=${userId}`,
  ]);
  return new Response(null, { status: 204 });
});

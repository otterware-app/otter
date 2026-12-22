import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { beforeEach, afterEach, describe, expect, it, vi } from "vite-plus/test";
import { Database } from "./test-database";
import {
  createFolder,
  folderAccess,
  driveMembers,
  listFolders,
  updateFolder,
  deleteFolder,
  transferDrive,
} from "./folders";
import { authenticate, assertCanWrite } from "./actor";
import { createAuth } from "./auth";
import { createArtifact } from "./artifacts/documents";
import { signContentGrant, startContentSession } from "./content";
import type { Env, AuthenticatedActor } from "./types";

const readCreated = S.decodeUnknownSync(
  S.Struct({ data: S.Struct({ id: S.String, slug: S.String }) }),
);
const readList = S.decodeUnknownSync(S.Struct({ data: S.Array(S.Unknown) }));

vi.mock("cloudflare:workers", () => ({ waitUntil: vi.fn() }));
let db: Database, env: Env;
const owner: AuthenticatedActor = {
  type: "user",
  id: "owner",
  name: "Owner",
  userId: "owner",
  ownerUserId: "owner",
  folderId: "private",
  roles: ["owner"],
  permissions: {},
};
beforeEach(() => {
  db = new Database();
  env = {
    DB: db as unknown as D1Database,
    APP_URL: "http://drive.test",
    CONTENT_URL: "http://content.test",
    CONTENT_SIGNING_KEY: "testing-content-signing-key-thirty-two-characters",
    BETTER_AUTH_SECRET: "test-secret-at-least-thirty-two-characters",
    OTTER_AUTH_URL: "http://issuer.test/v1/auth",
  } as Env;
  for (const id of ["owner", "editor", "viewer", "stranger"])
    db.sqlite
      .prepare(
        "INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,1,?,?)",
      )
      .run(id, id, `${id}@example.com`, "2026-01-01", "2026-01-01");
  db.sqlite.exec(
    "INSERT INTO folder(id,name,slug,owner_user_id,parent_id,kind,created_at,updated_at) VALUES('private','My Drive','private','owner',NULL,'personal','2026-01-01','2026-01-01')",
  );
});
afterEach(() => db.sqlite.close());
const request = (body: object, method: "POST" | "PATCH" = "POST") =>
  new Request("http://drive.test/api/v1/folders", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
async function create(name: string, parentId?: string) {
  return readCreated(
    await (
      await Effect.runPromise(
        createFolder(
          request({ name, ...(parentId ? { parentId } : { kind: "shared" }) }),
          env,
          owner,
        ),
      )
    ).json(),
  ).data;
}
async function asUser(userId: string, folderId: string) {
  const access = await Effect.runPromise(folderAccess(env, userId, folderId));
  return {
    ...owner,
    id: userId,
    userId,
    folderId,
    roles: [access.role],
    ownerUserId: access.ownerUserId,
  };
}
describe("personal and shared drives", () => {
  it("inherits view/edit access through recursive folders and revokes it for browser and CLI immediately", async () => {
    const shared = await create("Zentio"),
      child = await create("Project", shared.id),
      grandchild = await create("Design", child.id);
    await Effect.runPromise(
      driveMembers(request({ email: "editor@example.com", role: "editor" }), env, owner, shared.id),
    );
    await Effect.runPromise(
      driveMembers(request({ email: "viewer@example.com", role: "viewer" }), env, owner, shared.id),
    );
    expect((await Effect.runPromise(folderAccess(env, "editor", grandchild.id))).role).toBe(
      "editor",
    );
    expect(() => assertCanWrite({ ...owner, roles: ["viewer"] })).toThrow("edit access");
    const editor = await asUser("editor", grandchild.id);
    const artifact = readCreated(
      await (
        await Effect.runPromise(
          createArtifact(request({ slug: "report", title: "Report" }), env, editor),
        )
      ).json(),
    );
    expect(
      db.sqlite.prepare("SELECT owner_user_id FROM artifact WHERE id=?").get(artifact.data.id)
        ?.owner_user_id,
    ).toBe("owner");
    await expect(Effect.runPromise(folderAccess(env, "editor", "private"))).rejects.toThrow(
      "Folder not found",
    );
    await expect(Effect.runPromise(folderAccess(env, "stranger", grandchild.id))).rejects.toThrow(
      "Folder not found",
    );
    const member = db.sqlite
      .prepare("SELECT id FROM drive_member WHERE email='editor@example.com'")
      .get()!;
    await Effect.runPromise(
      driveMembers(
        new Request("http://drive.test", { method: "DELETE" }),
        env,
        owner,
        shared.id,
        String(member.id),
      ),
    );
    await expect(Effect.runPromise(folderAccess(env, "editor", grandchild.id))).rejects.toThrow(
      "Folder not found",
    );
    const lists = readList(
      await (await Effect.runPromise(listFolders(env, { ...owner, userId: "editor" }))).json(),
    );
    expect(lists.data).toHaveLength(0);
  });
  it("revokes previously issued document preview grants when membership is removed", async () => {
    const drive = await create("Shared"),
      child = await create("Nested", drive.id);
    await Effect.runPromise(
      driveMembers(request({ email: "viewer@example.com", role: "viewer" }), env, owner, drive.id),
    );
    const artifact = readCreated(
      await (
        await Effect.runPromise(
          createArtifact(
            request({ slug: "report", title: "Report" }),
            env,
            await asUser("owner", child.id),
          ),
        )
      ).json(),
    );
    const token = await Effect.runPromise(
      signContentGrant(env, {
        artifactId: artifact.data.id,
        versionId: "version",
        entryPath: "index.html",
        principal: { userId: "viewer" },
      }),
    );
    const req = new Request(`http://content.test/raw/session/${token}`);
    expect((await Effect.runPromise(startContentSession(req, env, token))).status).toBe(302);
    db.sqlite.exec("DELETE FROM drive_member");
    await expect(Effect.runPromise(startContentSession(req, env, token))).rejects.toThrow(
      "Document access was removed",
    );
  });
  it("keeps drive-scoped API keys inside their subtree and blocks self-containment", async () => {
    const drive = await create("Shared"),
      child = await create("Child", drive.id),
      grandchild = await create("Grandchild", child.id),
      other = await create("Other");
    expect(
      (await Effect.runPromise(folderAccess(env, "owner", grandchild.id, drive.id))).role,
    ).toBe("owner");
    await expect(
      Effect.runPromise(folderAccess(env, "owner", other.id, drive.id)),
    ).rejects.toThrow();
    await expect(
      Effect.runPromise(
        updateFolder(request({ parentId: grandchild.id }, "PATCH"), env, owner, child.id),
      ),
    ).rejects.toThrow("cannot contain itself");
    await expect(
      Effect.runPromise(
        updateFolder(request({ parentId: other.id }, "PATCH"), env, owner, child.id),
      ),
    ).rejects.toThrow("same drive");
    await expect(Effect.runPromise(deleteFolder(env, owner, drive.id))).rejects.toThrow("empty");
    await Effect.runPromise(deleteFolder(env, owner, grandchild.id));
    await Effect.runPromise(deleteFolder(env, owner, child.id));
    await Effect.runPromise(deleteFolder(env, owner, drive.id));
  });
  it("lets editors rename a folder, and leaves drives and moves to the owner", async () => {
    const drive = await create("Shared"),
      child = await create("Child", drive.id),
      other = await create("Other", drive.id);
    for (const role of ["editor", "viewer"])
      await Effect.runPromise(
        driveMembers(request({ email: `${role}@example.com`, role }), env, owner, drive.id),
      );
    const change = async (userId: string, id: string, body: object) =>
      Effect.runPromise(updateFolder(request(body, "PATCH"), env, await asUser(userId, id), id));
    const renamed = await change("editor", child.id, { name: "Renamed" });
    expect(await renamed.json()).toMatchObject({
      data: { name: "Renamed", parentId: drive.id, role: "editor" },
    });
    for (const refused of [
      change("editor", drive.id, { name: "Mine" }),
      change("editor", child.id, { name: "Child", parentId: other.id }),
      change("viewer", child.id, { name: "Child" }),
      Effect.runPromise(
        updateFolder(
          request({ name: "Child" }, "PATCH"),
          env,
          { ...owner, type: "api_key" },
          child.id,
        ),
      ),
    ])
      await expect(refused).rejects.toThrow("Only the drive owner can reorganize folders.");
    const moved = await change("owner", child.id, { parentId: other.id });
    expect(await moved.json()).toMatchObject({ data: { name: "Renamed", parentId: other.id } });
  });
  it("keeps My Drive's name, and drives at the top", async () => {
    const drive = await create("Shared");
    await expect(
      Effect.runPromise(updateFolder(request({ name: "Mine" }, "PATCH"), env, owner, "private")),
    ).rejects.toThrow("always called My Drive");
    expect(
      (
        await Effect.runPromise(
          updateFolder(request({ name: "My Drive" }, "PATCH"), env, owner, "private"),
        )
      ).status,
    ).toBe(200);
    await expect(
      Effect.runPromise(
        updateFolder(request({ parentId: "private" }, "PATCH"), env, owner, drive.id),
      ),
    ).rejects.toThrow("cannot be moved inside a folder");
  });
  it("rejects one of two concurrent moves that would form a cycle", async () => {
    const drive = await create("Shared"),
      a = await create("A", drive.id),
      b = await create("B", drive.id);
    const results = await Promise.allSettled([
      Effect.runPromise(updateFolder(request({ parentId: b.id }, "PATCH"), env, owner, a.id)),
      Effect.runPromise(updateFolder(request({ parentId: a.id }, "PATCH"), env, owner, b.id)),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect((await Effect.runPromise(folderAccess(env, "owner", a.id))).driveId).toBe(drive.id);
    expect((await Effect.runPromise(folderAccess(env, "owner", b.id))).driveId).toBe(drive.id);
  });
  it("only permits shared drive owners to invite; personal folders cannot be shared", async () => {
    const drive = await create("Shared");
    await Effect.runPromise(
      driveMembers(request({ email: "editor@example.com", role: "editor" }), env, owner, drive.id),
    );
    await expect(
      Effect.runPromise(
        driveMembers(
          request({ email: "stranger@example.com", role: "editor" }),
          env,
          await asUser("editor", drive.id),
          drive.id,
        ),
      ),
    ).rejects.toThrow("Only the shared drive owner");
    await expect(
      Effect.runPromise(
        driveMembers(
          request({ email: "stranger@example.com", role: "viewer" }),
          env,
          owner,
          "private",
        ),
      ),
    ).rejects.toThrow("Only the shared drive owner");
  });
  it("transfers a shared drive and all descendants while keeping the former owner as an editor", async () => {
    const shared = await create("Shared"),
      child = await create("Nested", shared.id);
    await Effect.runPromise(
      driveMembers(request({ email: "editor@example.com", role: "editor" }), env, owner, shared.id),
    );
    const artifact = readCreated(
      await (
        await Effect.runPromise(
          createArtifact(
            request({ slug: "report", title: "Report" }),
            env,
            await asUser("owner", child.id),
          ),
        )
      ).json(),
    );
    await Effect.runPromise(transferDrive(request({ userId: "editor" }), env, owner, shared.id));
    expect((await Effect.runPromise(folderAccess(env, "editor", child.id))).role).toBe("owner");
    expect((await Effect.runPromise(folderAccess(env, "owner", child.id))).role).toBe("editor");
    expect(
      db.sqlite.prepare("SELECT owner_user_id FROM artifact WHERE id=?").get(artifact.data.id)
        ?.owner_user_id,
    ).toBe("editor");
    expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });
  it("honors a revoked membership with an otherwise valid bearer session", async () => {
    const drive = await create("Shared"),
      child = await create("Nested", drive.id);
    await Effect.runPromise(
      driveMembers(request({ email: "editor@example.com", role: "editor" }), env, owner, drive.id),
    );
    const auth = createAuth(env);
    db.sqlite
      .prepare(
        "INSERT INTO session(id,userId,token,expiresAt,createdAt,updatedAt) VALUES(?,?,?,?,?,?)",
      )
      .run(
        "s",
        "editor",
        "sessiontoken",
        new Date(Date.now() + 60000).toISOString(),
        new Date().toISOString(),
        new Date().toISOString(),
      );
    const req = new Request("http://drive.test/api/v1/me", {
      headers: {
        authorization: "Bearer sessiontoken",
        "x-otterdrive-folder": child.id,
      },
    });
    expect((await Effect.runPromise(authenticate(req, env, auth))).roles).toEqual(["editor"]);
    db.sqlite.exec("DELETE FROM drive_member");
    await expect(Effect.runPromise(authenticate(req, env, auth))).rejects.toThrow(
      "Folder not found",
    );
  });
});

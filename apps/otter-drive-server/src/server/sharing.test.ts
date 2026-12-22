import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  sharingResponseSchema,
  sharedWithMeResponseSchema,
  peopleResponseSchema,
  sharedLinkResponseSchema,
  linkPreviewResponseSchema,
  acceptLinkResponseSchema,
  artifactResponseSchema,
  type SharingResponse,
} from "@otter/contracts/drive";
import { Database } from "./test-database";
import { authenticate } from "./actor";
import {
  archiveArtifact,
  listArtifacts,
  moveArtifact,
  showArtifact,
  updateArtifact,
} from "./artifacts/documents";
import { permanentlyDeleteArtifact } from "./artifacts/deletion";
import { createAuth } from "./auth";
import { signContentGrant, startContentSession } from "./content";
import {
  createFolder,
  ensurePersonalDrive,
  folderAccess,
  listFolders,
  updateFolder,
} from "./folders";
import { acceptLink, artifactSharing, folderSharing, sharedWithMe, suggestPeople } from "./sharing";
import { openLink } from "./public-links";
import type { AuthenticatedActor, Env } from "./types";

const readSharing = S.decodeUnknownSync(sharingResponseSchema);
function responseData<A>(schema: S.Decoder<{ data: A }>) {
  const decode = S.decodeUnknownSync(schema);
  return async (response: Response | Promise<Response>) =>
    decode(await (await response).json()).data;
}
const data = responseData(sharingResponseSchema);
const created = responseData(
  S.Struct({ data: S.Struct({ id: S.String, slug: S.String, role: S.String }) }),
);
const listedItems = responseData(
  S.Struct({ data: S.Array(S.Struct({ id: S.String, role: S.String })) }),
);
const sharedItems = responseData(sharedWithMeResponseSchema);
const peopleData = responseData(peopleResponseSchema);
const linkData = responseData(sharedLinkResponseSchema);
const previewData = responseData(linkPreviewResponseSchema);
const accepted = responseData(acceptLinkResponseSchema);
const artifactData = responseData(artifactResponseSchema);
const readEmail = S.decodeUnknownSync(
  S.Struct({ to: S.mutable(S.Array(S.String)), text: S.String }),
);

vi.mock("cloudflare:workers", () => ({ waitUntil: vi.fn() }));

let db: Database, env: Env;

function actor(userId: string, folderId = `home_${userId}`, roles = ["owner"]) {
  return {
    type: "user",
    id: userId,
    name: userId,
    userId,
    folderId,
    roles,
    permissions: {},
  } satisfies AuthenticatedActor;
}
/** The actor for a request that names `folderId`, as `authenticate` builds it. */
async function inFolder(userId: string, folderId: string) {
  const access = await Effect.runPromise(folderAccess(env, userId, folderId));
  return {
    ...actor(userId, folderId, [access.role]),
    ownerUserId: access.ownerUserId,
  };
}
const owner = actor("owner");

function body(value: object, method: "POST" | "PATCH" | "PUT" = "POST") {
  return new Request("http://drive.test/api/v1/x", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  });
}
const get = () => new Request("http://drive.test/api/v1/x");
const del = () => new Request("http://drive.test/api/v1/x", { method: "DELETE" });

async function folder(name: string, parentId?: string) {
  return created(
    Effect.runPromise(
      createFolder(body(parentId ? { name, parentId } : { name, kind: "shared" }), env, owner),
    ),
  );
}

function publish(id: string, folderId: string, title = id) {
  db.sqlite
    .prepare(
      `INSERT INTO artifact(id,folder_id,owner_user_id,created_by_actor_type,created_by_actor_id,slug,title,state,created_at,updated_at)
       VALUES(?,?,'owner','user','owner',?,?,'published','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
    )
    .run(id, folderId, id, title);
  return id;
}

beforeEach(async () => {
  db = new Database();
  env = {
    DB: db as unknown as D1Database,
    APP_URL: "http://drive.test",
    CONTENT_URL: "http://content.test",
    CONTENT_SIGNING_KEY: "testing-content-signing-key-thirty-two-characters",
    BETTER_AUTH_SECRET: "test-secret-at-least-thirty-two-characters",
    OTTER_AUTH_URL: "http://issuer.test/v1/auth",
  } as Env;
  for (const id of ["owner", "alex", "sam", "stranger"]) {
    db.sqlite
      .prepare(
        "INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,1,?,?)",
      )
      .run(id, `${id} name`, `${id}@example.com`, "2026-01-01", "2026-01-01");
    await Effect.runPromise(ensurePersonalDrive(env, id));
  }
});
afterEach(() => db.sqlite.close());

describe("sharing folders", () => {
  it("shares a folder and everything inside it without drive membership", async () => {
    const projects = await folder("Projects", "home_owner");
    const design = await folder("Design", projects.id);
    publish("spec", design.id);
    const sharing = await data(
      Effect.runPromise(
        folderSharing(
          body({ emails: ["Alex@Example.com"], role: "viewer" }),
          env,
          owner,
          projects.id,
          ["people"],
        ),
      ),
    );
    expect(sharing.people).toMatchObject([
      { email: "alex@example.com", userId: "alex", role: "viewer" },
    ]);

    // The folder and its subfolders, but never the drive above them.
    expect((await Effect.runPromise(folderAccess(env, "alex", design.id))).role).toBe("viewer");
    expect((await Effect.runPromise(folderAccess(env, "alex", design.id))).member).toBe(false);
    await expect(Effect.runPromise(folderAccess(env, "alex", "home_owner"))).rejects.toThrow();
    const folders = await listedItems(Effect.runPromise(listFolders(env, actor("alex"))));
    expect(folders.map((item) => [item.id, item.role])).toEqual(
      expect.arrayContaining([
        [projects.id, "viewer"],
        [design.id, "viewer"],
      ]),
    );
    expect(folders.some((item) => item.id === "home_owner")).toBe(false);

    // Documents inside it list and open as a viewer, read-only.
    const alex = await inFolder("alex", design.id);
    const listed = await listedItems(
      Effect.runPromise(
        listArtifacts(new Request("http://drive.test/api/v1/artifacts"), env, alex),
      ),
    );
    expect(listed).toMatchObject([{ id: "spec", role: "viewer" }]);
    await expect(Effect.runPromise(archiveArtifact(env, alex, "spec"))).rejects.toThrow(
      "edit access",
    );

    // The descendant shows the inherited access in its own dialog.
    const inner = await data(Effect.runPromise(folderSharing(get(), env, owner, design.id, [])));
    expect(inner.people).toMatchObject([
      {
        email: "alex@example.com",
        inheritedFrom: { id: projects.id, name: "Projects" },
      },
    ]);

    // Revoking the folder share ends access everywhere below it.
    await Effect.runPromise(
      folderSharing(del(), env, owner, projects.id, ["people", sharing.people[0]!.id]),
    );
    await expect(Effect.runPromise(folderAccess(env, "alex", design.id))).rejects.toThrow(
      "Folder not found",
    );
  });

  it("lets editors share, add folders and rename them, but not viewers", async () => {
    const projects = await folder("Projects", "home_owner");
    await Effect.runPromise(
      folderSharing(
        body({ emails: ["alex@example.com"], role: "editor" }),
        env,
        owner,
        projects.id,
        ["people"],
      ),
    );
    await Effect.runPromise(
      folderSharing(
        body({ emails: ["sam@example.com"], role: "viewer" }),
        env,
        actor("alex"),
        projects.id,
        ["people"],
      ),
    );
    await expect(
      Effect.runPromise(
        folderSharing(
          body({ emails: ["stranger@example.com"], role: "viewer" }),
          env,
          actor("sam"),
          projects.id,
          ["people"],
        ),
      ),
    ).rejects.toThrow("edit access to share");
    const child = await created(
      Effect.runPromise(
        createFolder(body({ name: "Alex notes", parentId: projects.id }), env, actor("alex")),
      ),
    );
    expect(child.role).toBe("editor");
    await Effect.runPromise(
      updateFolder(body({ name: "Notes" }, "PATCH"), env, actor("alex"), child.id),
    );
    await expect(
      Effect.runPromise(
        updateFolder(body({ parentId: "home_owner" }, "PATCH"), env, actor("alex"), child.id),
      ),
    ).rejects.toThrow("Only the drive owner");
  });

  it("keeps the personal drive private and named My Drive", async () => {
    await expect(
      Effect.runPromise(
        folderSharing(
          body({ emails: ["alex@example.com"], role: "viewer" }),
          env,
          owner,
          "home_owner",
          ["people"],
        ),
      ),
    ).rejects.toThrow("personal drive is private");
    await expect(
      Effect.runPromise(updateFolder(body({ name: "chris" }, "PATCH"), env, owner, "home_owner")),
    ).rejects.toThrow("always called My Drive");
    const sharing = await data(
      Effect.runPromise(folderSharing(get(), env, owner, "home_owner", [])),
    );
    expect(sharing).toMatchObject({
      resource: { name: "My Drive", folderKind: "personal" },
      drive: { kind: "personal", memberCount: 1 },
      canShare: false,
    });
  });

  it("manages a shared drive’s members from its own sharing, owner only", async () => {
    const zentio = await folder("Zentio");
    const sharing = await data(
      Effect.runPromise(
        folderSharing(
          body({
            emails: ["alex@example.com", "new@example.com"],
            role: "editor",
          }),
          env,
          owner,
          zentio.id,
          ["people"],
        ),
      ),
    );
    expect(sharing.drive).toMatchObject({ kind: "shared", memberCount: 3 });
    expect(sharing.people.map((entry) => [entry.email, entry.userId])).toEqual([
      ["alex@example.com", "alex"],
      ["new@example.com", null],
    ]);
    expect((await Effect.runPromise(folderAccess(env, "alex", zentio.id))).member).toBe(true);
    await expect(
      Effect.runPromise(
        folderSharing(
          body({ emails: ["sam@example.com"], role: "viewer" }),
          env,
          actor("alex"),
          zentio.id,
          ["people"],
        ),
      ),
    ).rejects.toThrow("Only the shared drive owner");
    await expect(
      Effect.runPromise(
        folderSharing(body({ role: "viewer" }, "PUT"), env, owner, zentio.id, ["link"]),
      ),
    ).rejects.toThrow("Share a drive by adding members");
  });

  it("refuses to add the owner", async () => {
    const projects = await folder("Projects", "home_owner");
    await expect(
      Effect.runPromise(
        folderSharing(
          body({ emails: ["owner@example.com"], role: "viewer" }),
          env,
          actor("owner"),
          projects.id,
          ["people"],
        ),
      ),
    ).rejects.toThrow("owns this already");
  });
});

describe("sharing documents", () => {
  it("lists the nearest grant per person while access still uses the strongest role", async () => {
    const projects = await folder("Projects", "home_owner");
    const design = await folder("Design", projects.id);
    publish("plan", design.id);
    const emails = ["alex@example.com", "sam@example.com"];
    await Effect.runPromise(
      folderSharing(body({ emails, role: "editor" }), env, owner, projects.id, ["people"]),
    );
    await Effect.runPromise(
      folderSharing(body({ emails, role: "viewer" }), env, owner, design.id, ["people"]),
    );
    const sharing = await data(
      Effect.runPromise(
        artifactSharing(
          body({ emails: ["Sam@example.com", "sam@example.com"], role: "viewer" }),
          env,
          await inFolder("owner", design.id),
          "plan",
          ["people"],
        ),
      ),
    );
    expect(sharing.people).toMatchObject([
      { userId: "sam", role: "viewer", inheritedFrom: null },
      { userId: "alex", role: "viewer", inheritedFrom: { id: design.id, name: "Design" } },
    ]);
    const items = await sharedItems(Effect.runPromise(sharedWithMe(env, actor("sam"))));
    expect(items.find((item) => item.artifact?.id === "plan")).toMatchObject({
      role: "editor",
      owner: { userId: "owner" },
      sharedBy: { userId: "owner" },
    });
  });

  it("opens a document shared on its own by id, and only that document", async () => {
    const projects = await folder("Projects", "home_owner");
    publish("report", projects.id, "Report");
    publish("secret", projects.id, "Secret");
    await Effect.runPromise(
      artifactSharing(
        body({ emails: ["alex@example.com"], role: "viewer" }),
        env,
        await inFolder("owner", projects.id),
        "report",
        ["people"],
      ),
    );
    // Alex's request names Alex's own drive, as a link to the document does.
    const alex = actor("alex");
    const report = await artifactData(Effect.runPromise(showArtifact(env, alex, "report")));
    expect(report).toMatchObject({ role: "viewer", shared: true });
    await expect(Effect.runPromise(showArtifact(env, alex, "secret"))).rejects.toThrow(
      "Document not found",
    );
    await expect(Effect.runPromise(folderAccess(env, "alex", projects.id))).rejects.toThrow();

    // Owning your own drive grants nothing on someone else's document.
    await expect(
      Effect.runPromise(updateArtifact(body({ title: "Mine" }, "PATCH"), env, alex, "report")),
    ).rejects.toThrow("edit access");
    await expect(Effect.runPromise(archiveArtifact(env, alex, "report"))).rejects.toThrow(
      "edit access",
    );
    await expect(
      Effect.runPromise(permanentlyDeleteArtifact(env, alex, "report")),
    ).rejects.toThrow();
    await expect(
      Effect.runPromise(moveArtifact(body({ folderId: "home_alex" }), env, alex, "report")),
    ).rejects.toThrow("Only drive owners");
  });

  it("lets a document editor edit it, and no more", async () => {
    const projects = await folder("Projects", "home_owner");
    publish("report", projects.id, "Report");
    await Effect.runPromise(
      artifactSharing(
        body({ emails: ["alex@example.com"], role: "editor" }),
        env,
        await inFolder("owner", projects.id),
        "report",
        ["people"],
      ),
    );
    const alex = actor("alex");
    const updated = await artifactData(
      Effect.runPromise(updateArtifact(body({ title: "Report v2" }, "PATCH"), env, alex, "report")),
    );
    expect(updated).toMatchObject({ title: "Report v2", role: "editor" });
    await Effect.runPromise(archiveArtifact(env, alex, "report"));
    await expect(Effect.runPromise(permanentlyDeleteArtifact(env, alex, "report"))).rejects.toThrow(
      "Only the drive owner",
    );
  });

  it("raises a drive viewer to editor on one shared document", async () => {
    const zentio = await folder("Zentio");
    publish("plan", zentio.id);
    publish("other", zentio.id);
    await Effect.runPromise(
      folderSharing(body({ emails: ["alex@example.com"], role: "viewer" }), env, owner, zentio.id, [
        "people",
      ]),
    );
    await Effect.runPromise(
      artifactSharing(
        body({ emails: ["alex@example.com"], role: "editor" }),
        env,
        await inFolder("owner", zentio.id),
        "plan",
        ["people"],
      ),
    );
    const alex = await inFolder("alex", zentio.id);
    const listed = await listedItems(
      Effect.runPromise(
        listArtifacts(new Request("http://drive.test/api/v1/artifacts"), env, alex),
      ),
    );
    expect(Object.fromEntries(listed.map((item) => [item.id, item.role]))).toEqual({
      plan: "editor",
      other: "viewer",
    });
  });

  it("serves content to a document share and stops when it is removed", async () => {
    const projects = await folder("Projects", "home_owner");
    publish("report", projects.id);
    const sharing = await data(
      Effect.runPromise(
        artifactSharing(
          body({ emails: ["alex@example.com"], role: "viewer" }),
          env,
          await inFolder("owner", projects.id),
          "report",
          ["people"],
        ),
      ),
    );
    const token = await Effect.runPromise(
      signContentGrant(env, {
        artifactId: "report",
        versionId: "version",
        entryPath: "index.html",
        principal: { userId: "alex" },
      }),
    );
    const request = new Request(`http://content.test/raw/session/${token}`);
    expect((await Effect.runPromise(startContentSession(request, env, token))).status).toBe(302);
    // Alex leaves it.
    const left = await Effect.runPromise(
      artifactSharing(del(), env, actor("alex"), "report", ["people", sharing.people[0]!.id]),
    );
    expect(left.status).toBe(204);
    await expect(Effect.runPromise(startContentSession(request, env, token))).rejects.toThrow(
      "Document access was removed",
    );
  });

  it("names people before they have signed in", async () => {
    publish("report", "home_owner");
    const sharing = await data(
      Effect.runPromise(
        artifactSharing(
          body({ emails: ["later@example.com"], role: "viewer", notify: true }),
          env,
          owner,
          "report",
          ["people"],
        ),
      ),
    );
    expect(sharing.people).toMatchObject([
      { email: "later@example.com", userId: null, name: null },
    ]);
  });
});

describe("links", () => {
  it("keeps a named invitation when the link someone first joined through changes or closes", async () => {
    const projects = await folder("Projects", "home_owner");
    const link = (role: string) =>
      data(
        Effect.runPromise(folderSharing(body({ role }, "PUT"), env, owner, projects.id, ["link"])),
      );
    const enabled = await link("viewer");
    await Effect.runPromise(acceptLink(env, actor("alex"), enabled.link!.url.split("/s/")[1]!));
    await Effect.runPromise(
      folderSharing(
        body({ emails: ["alex@example.com"], role: "viewer" }),
        env,
        owner,
        projects.id,
        ["people"],
      ),
    );
    const updated = await link("editor");
    expect(updated.link?.url).toBe(enabled.link?.url);
    expect(updated.people).toMatchObject([{ userId: "alex", role: "viewer", viaLink: false }]);
    await Effect.runPromise(folderSharing(del(), env, owner, projects.id, ["link"]));
    expect((await Effect.runPromise(folderAccess(env, "alex", projects.id))).role).toBe("viewer");
  });

  it("inherits people and links only from folders inside an API key’s scope", async () => {
    const projects = await folder("Projects", "home_owner");
    const design = await folder("Design", projects.id);
    publish("plan", design.id);
    await Effect.runPromise(
      folderSharing(body({ role: "editor" }, "PUT"), env, owner, projects.id, ["link"]),
    );
    await Effect.runPromise(
      folderSharing(
        body({ emails: ["sam@example.com"], role: "editor" }),
        env,
        owner,
        projects.id,
        ["people"],
      ),
    );
    const key = {
      ...actor("owner", design.id),
      id: "key",
      type: "api_key",
      keyScopeId: design.id,
      permissions: { artifact: ["read"] },
    } satisfies AuthenticatedActor;
    const read = () => data(Effect.runPromise(artifactSharing(get(), env, key, "plan", [])));
    expect(await read()).toMatchObject({ canShare: false, inheritedLink: null, people: [] });
    await Effect.runPromise(
      folderSharing(body({ role: "viewer" }, "PUT"), env, owner, design.id, ["link"]),
    );
    await Effect.runPromise(
      folderSharing(body({ emails: ["alex@example.com"], role: "viewer" }), env, owner, design.id, [
        "people",
      ]),
    );
    expect(await read()).toMatchObject({
      link: null,
      inheritedLink: { folderId: design.id, folderName: "Design", role: "viewer" },
      people: [{ userId: "alex", inheritedFrom: { id: design.id, name: "Design" } }],
    });
    expect(
      await data(Effect.runPromise(folderSharing(get(), env, key, design.id, []))),
    ).toMatchObject({
      link: { role: "viewer" },
      inheritedLink: null,
      people: [{ userId: "alex", inheritedFrom: null }],
    });
  });

  it("adds whoever opens the link, and removes them when it is turned off", async () => {
    const projects = await folder("Projects", "home_owner");
    publish("report", projects.id);
    const enabled = await data(
      Effect.runPromise(
        folderSharing(body({ role: "viewer" }, "PUT"), env, owner, projects.id, ["link"]),
      ),
    );
    const token = enabled.link!.url.split("/s/")[1]!;
    expect(enabled.link!.url).toBe(`http://drive.test/s/${token}`);

    const opened = await accepted(Effect.runPromise(acceptLink(env, actor("stranger"), token)));
    expect(opened).toMatchObject({ type: "folder", folderId: projects.id });
    expect((await Effect.runPromise(folderAccess(env, "stranger", projects.id))).role).toBe(
      "viewer",
    );
    const sharing = await data(
      Effect.runPromise(folderSharing(get(), env, owner, projects.id, [])),
    );
    expect(sharing.people).toMatchObject([{ email: "stranger@example.com", viaLink: true }]);

    // The owner doesn't gain a share by opening their own link.
    await Effect.runPromise(acceptLink(env, owner, token));
    expect(
      (await data(Effect.runPromise(folderSharing(get(), env, owner, projects.id, [])))).people,
    ).toHaveLength(1);

    // Raising the link's role raises everyone who joined through it.
    await Effect.runPromise(
      folderSharing(body({ role: "editor" }, "PUT"), env, owner, projects.id, ["link"]),
    );
    expect((await Effect.runPromise(folderAccess(env, "stranger", projects.id))).role).toBe(
      "editor",
    );

    await Effect.runPromise(folderSharing(del(), env, owner, projects.id, ["link"]));
    await expect(Effect.runPromise(folderAccess(env, "stranger", projects.id))).rejects.toThrow();
    await expect(Effect.runPromise(acceptLink(env, actor("sam"), token))).rejects.toThrow(
      "no longer works",
    );
  });

  it("opens a document link to its folder and slug", async () => {
    publish("report", "home_owner");
    const enabled = await data(
      Effect.runPromise(
        artifactSharing(body({ role: "viewer" }, "PUT"), env, owner, "report", ["link"]),
      ),
    );
    const token = enabled.link!.url.split("/s/")[1]!;
    expect(await accepted(Effect.runPromise(acceptLink(env, actor("alex"), token)))).toEqual({
      type: "artifact",
      folderId: "home_owner",
      folderSlug: "home-owner",
      slug: "report",
    });
    expect(
      await artifactData(Effect.runPromise(showArtifact(env, actor("alex"), "report"))),
    ).toMatchObject({
      role: "viewer",
    });
  });
});

describe("links without signing in", () => {
  /** A current version with one file, kept in a fake bucket. */
  function withVersion(id: string, text = `# ${id}`) {
    db.sqlite
      .prepare(
        `INSERT INTO artifact_version (id, artifact_id, number, label, entry_path, created_at, created_by_user_id, created_by_name, file_count, byte_size, content_hash)
         VALUES (?, ?, 1, '', 'README.md', '2026-01-01T00:00:00.000Z', 'owner', 'owner name', 1, ?, 'hash')`,
      )
      .run(`${id}-v1`, id, text.length);
    db.sqlite
      .prepare(
        "INSERT INTO artifact_file (version_id, path, content_type, size, sha256, r2_key) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(`${id}-v1`, "README.md", "text/markdown", text.length, "sha", `key/${id}`);
    db.sqlite
      .prepare("UPDATE artifact SET current_version_id = ?, version_count = 1 WHERE id = ?")
      .run(`${id}-v1`, id);
    objects.set(`key/${id}`, text);
    return id;
  }
  const objects = new Map<string, string>();
  const open = (token: string, rest: string[] = [], query = "") =>
    Effect.runPromise(
      openLink(new Request(`http://drive.test/api/v1/links/${token}${query}`), env, token, rest),
    );
  async function linkTo(target: "folder" | "artifact", id: string) {
    const share = target === "folder" ? folderSharing : artifactSharing;
    const enabled = await data(
      Effect.runPromise(share(body({ role: "editor" }, "PUT"), env, owner, id, ["link"])),
    );
    return enabled.link!.url.split("/s/")[1]!;
  }

  beforeEach(() => {
    objects.clear();
    env.ARTIFACTS = {
      get: vi.fn(async (key: string) => {
        const text = objects.get(key);
        return text === undefined ? null : { body: new Response(text).body, size: text.length };
      }),
    } as unknown as R2Bucket;
  });

  it("shows a shared document, its content and a content session to anyone", async () => {
    withVersion(publish("report", "home_owner", "Quarterly report"));
    publish("secret", "home_owner");
    const token = await linkTo("artifact", "report");

    expect(await linkData(open(token))).toMatchObject({
      type: "artifact",
      name: "Quarterly report",
      folder: null,
      document: {
        id: "report",
        version: { number: 1, entryPath: "README.md" },
      },
    });
    const content = await open(token, ["documents", "report", "content"]);
    expect(await content.text()).toBe("# report");
    expect(content.headers.get("cache-control")).toBe("private, no-store");
    // Uploaded content never renders on the app's origin.
    expect(content.headers.get("content-disposition")).toBe("attachment");
    expect(content.headers.get("content-security-policy")).toContain("sandbox");

    const preview = await previewData(open(token, ["documents", "report"]));
    expect(preview.contentType).toBe("text/markdown");
    const grant = preview.url.split("/raw/session/")[1]!;
    const request = new Request(preview.url);
    expect((await Effect.runPromise(startContentSession(request, env, grant))).status).toBe(302);

    // Nothing else in the folder, and nothing once the link is off.
    await expect(open(token, ["documents", "secret"])).rejects.toThrow("no longer shared");
    await Effect.runPromise(artifactSharing(del(), env, owner, "report", ["link"]));
    await expect(open(token)).rejects.toThrow("no longer works");
    await expect(Effect.runPromise(startContentSession(request, env, grant))).rejects.toThrow(
      "no longer works",
    );
  });

  it("browses a shared folder and the folders inside it, never above", async () => {
    const projects = await folder("Projects", "home_owner");
    const design = await folder("Design", projects.id);
    withVersion(publish("plan", projects.id));
    withVersion(publish("mock", design.id));
    publish("draft-only", projects.id);
    db.sqlite.prepare("UPDATE artifact SET state = 'draft' WHERE id = 'draft-only'").run();
    withVersion(publish("outside", "home_owner"));
    const token = await linkTo("folder", projects.id);

    const top = await linkData(open(token));
    expect(top.name).toBe("Projects");
    expect(top.folder!.path).toEqual([{ id: projects.id, name: "Projects" }]);
    expect(top.folder!.folders).toEqual([{ id: design.id, name: "Design" }]);
    expect(top.folder!.documents).toMatchObject([{ id: "plan" }]);

    const inside = await linkData(open(token, [], `?folder=${design.id}`));
    expect(inside.folder!.path).toEqual([
      { id: projects.id, name: "Projects" },
      { id: design.id, name: "Design" },
    ]);
    expect(inside.folder!.documents).toMatchObject([{ id: "mock" }]);
    expect(await (await open(token, ["documents", "mock", "content"])).text()).toBe("# mock");

    await expect(open(token, [], "?folder=home_owner")).rejects.toThrow("isn’t shared");
    await expect(open(token, ["documents", "outside"])).rejects.toThrow("no longer shared");
    await expect(open(token, ["documents", "draft-only"])).rejects.toThrow("no longer shared");
    // Archived documents leave the link.
    await Effect.runPromise(archiveArtifact(env, await inFolder("owner", projects.id), "plan"));
    await expect(open(token, ["documents", "plan"])).rejects.toThrow("no longer shared");
  });

  it("names no link that does not exist", async () => {
    await expect(open("nope")).rejects.toThrow("no longer works");
  });
});

describe("shared with me", () => {
  it("lists what others shared directly, not what is in your drives", async () => {
    const projects = await folder("Projects", "home_owner");
    const zentio = await folder("Zentio");
    publish("report", "home_owner", "Report");
    publish("team-plan", zentio.id, "Team plan");
    await Effect.runPromise(
      folderSharing(
        body({ emails: ["alex@example.com"], role: "editor" }),
        env,
        owner,
        projects.id,
        ["people"],
      ),
    );
    await Effect.runPromise(
      artifactSharing(
        body({ emails: ["alex@example.com"], role: "viewer" }),
        env,
        owner,
        "report",
        ["people"],
      ),
    );
    // Alex is a member of Zentio: its documents are Alex's drive, not shares.
    await Effect.runPromise(
      folderSharing(body({ emails: ["alex@example.com"], role: "viewer" }), env, owner, zentio.id, [
        "people",
      ]),
    );
    await Effect.runPromise(
      artifactSharing(
        body({ emails: ["alex@example.com"], role: "editor" }),
        env,
        await inFolder("owner", zentio.id),
        "team-plan",
        ["people"],
      ),
    );
    const items = await sharedItems(Effect.runPromise(sharedWithMe(env, actor("alex"))));
    expect(items.map((item) => [item.type, item.folder?.id ?? item.artifact?.id])).toEqual(
      expect.arrayContaining([
        ["folder", projects.id],
        ["artifact", "report"],
      ]),
    );
    expect(items).toHaveLength(2);
    expect(items.every((item) => item.sharedBy?.userId === "owner")).toBe(true);
    expect(items.find((item) => item.type === "artifact")).toMatchObject({
      role: "viewer",
      folderSlug: "home-owner",
    });
  });

  it("suggests people you share with, by name or email", async () => {
    const zentio = await folder("Zentio");
    await Effect.runPromise(
      folderSharing(body({ emails: ["alex@example.com"], role: "viewer" }), env, owner, zentio.id, [
        "people",
      ]),
    );
    publish("report", "home_owner");
    await Effect.runPromise(
      artifactSharing(body({ emails: ["sam@example.com"], role: "viewer" }), env, owner, "report", [
        "people",
      ]),
    );
    const people = await peopleData(
      Effect.runPromise(
        suggestPeople(new Request("http://drive.test/api/v1/people?q="), env, owner),
      ),
    );
    expect(people.map((entry) => entry.email)).toEqual(["alex@example.com", "sam@example.com"]);
    const found = await peopleData(
      Effect.runPromise(
        suggestPeople(new Request("http://drive.test/api/v1/people?q=SAM"), env, owner),
      ),
    );
    expect(found.map((entry) => entry.email)).toEqual(["sam@example.com"]);
    // And the owner from Alex's side.
    const fromAlex = await peopleData(
      Effect.runPromise(
        suggestPeople(new Request("http://drive.test/api/v1/people"), env, actor("alex")),
      ),
    );
    expect(fromAlex.map((entry) => entry.email)).toEqual(["owner@example.com"]);
  });
});

describe("signing in", () => {
  it("resolves shares made to an email when its owner signs in", async () => {
    publish("report", "home_owner");
    await Effect.runPromise(
      artifactSharing(
        body({ emails: ["newcomer@example.com"], role: "viewer" }),
        env,
        owner,
        "report",
        ["people"],
      ),
    );
    db.sqlite
      .prepare(
        "INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,1,?,?)",
      )
      .run("newcomer", "Newcomer", "newcomer@example.com", "x", "x");
    const auth = createAuth(env);
    const context = await auth.$context;
    await context.internalAdapter.createSession("newcomer");
    expect(
      await artifactData(Effect.runPromise(showArtifact(env, actor("newcomer"), "report"))),
    ).toMatchObject({
      role: "viewer",
    });
    // And their browser requests authenticate as usual.
    const session = db.sqlite.prepare("SELECT token FROM session WHERE userId='newcomer'").get()!;
    const signedIn = await Effect.runPromise(
      authenticate(
        new Request("http://drive.test/api/v1/me", {
          headers: { authorization: `Bearer ${String(session.token)}` },
        }),
        env,
        auth,
      ),
    );
    expect(signedIn.folderId).toBe("home_newcomer");
  });
});

describe("sharing permissions", () => {
  it("never changes access given by name when a link is opened or turned off", async () => {
    publish("report", "home_owner");
    await Effect.runPromise(
      artifactSharing(
        body({ emails: ["alex@example.com"], role: "viewer" }),
        env,
        owner,
        "report",
        ["people"],
      ),
    );
    const enabled = await data(
      Effect.runPromise(
        artifactSharing(body({ role: "editor" }, "PUT"), env, owner, "report", ["link"]),
      ),
    );
    await Effect.runPromise(acceptLink(env, actor("alex"), enabled.link!.url.split("/s/")[1]!));
    const after = await data(Effect.runPromise(artifactSharing(get(), env, owner, "report", [])));
    expect(after.people).toMatchObject([
      { email: "alex@example.com", role: "viewer", viaLink: false },
    ]);
    await Effect.runPromise(artifactSharing(del(), env, owner, "report", ["link"]));
    expect(
      await artifactData(Effect.runPromise(showArtifact(env, actor("alex"), "report"))),
    ).toMatchObject({
      role: "viewer",
    });
  });

  it("keeps link access tied to the link", async () => {
    publish("report", "home_owner");
    const enabled = await data(
      Effect.runPromise(
        artifactSharing(body({ role: "editor" }, "PUT"), env, owner, "report", ["link"]),
      ),
    );
    await Effect.runPromise(acceptLink(env, actor("alex"), enabled.link!.url.split("/s/")[1]!));
    await expect(
      Effect.runPromise(
        artifactSharing(
          body({ emails: ["alex@example.com"], role: "editor" }),
          env,
          actor("alex"),
          "report",
          ["people"],
        ),
      ),
    ).rejects.toThrow("can’t add yourself");
  });

  it("hides folders and drives above what you can open, and link visitors from each other", async () => {
    const zentio = await folder("Zentio");
    const secret = await folder("Secret plans", zentio.id);
    publish("plan", secret.id);
    await Effect.runPromise(
      folderSharing(
        body({ emails: ["stranger@example.com"], role: "viewer" }),
        env,
        owner,
        secret.id,
        ["people"],
      ),
    );
    await Effect.runPromise(
      artifactSharing(
        body({ emails: ["alex@example.com"], role: "viewer" }),
        env,
        await inFolder("owner", secret.id),
        "plan",
        ["people"],
      ),
    );
    const enabled = await data(
      Effect.runPromise(
        artifactSharing(
          body({ role: "viewer" }, "PUT"),
          env,
          await inFolder("owner", secret.id),
          "plan",
          ["link"],
        ),
      ),
    );
    await Effect.runPromise(acceptLink(env, actor("sam"), enabled.link!.url.split("/s/")[1]!));

    const seenByAlex = await data(
      Effect.runPromise(artifactSharing(get(), env, actor("alex"), "plan", [])),
    );
    expect(seenByAlex.drive.name).toBe("its shared drive");
    expect(seenByAlex.people).toEqual([
      expect.objectContaining({ email: "alex@example.com" }),
      expect.objectContaining({
        email: "stranger@example.com",
        inheritedFrom: { id: secret.id, name: "a folder above" },
      }),
    ]);
    // The owner sees everything, the link visitor included.
    const seenByOwner = await data(
      Effect.runPromise(
        artifactSharing(get(), env, await inFolder("owner", secret.id), "plan", []),
      ),
    );
    expect(seenByOwner.drive.name).toBe("Zentio");
    expect(seenByOwner.people.map((entry) => entry.email)).toContain("sam@example.com");
    // Someone the folder was shared with sees the folder's name.
    const seenByStranger = await data(
      Effect.runPromise(artifactSharing(get(), env, actor("stranger"), "plan", [])),
    );
    expect(seenByStranger.people.find((entry) => entry.inheritedFrom)?.inheritedFrom?.name).toBe(
      "Secret plans",
    );
  });

  it("gives folder-scoped API keys no contacts", async () => {
    const zentio = await folder("Zentio");
    await Effect.runPromise(
      folderSharing(body({ emails: ["alex@example.com"], role: "viewer" }), env, owner, zentio.id, [
        "people",
      ]),
    );
    const key = {
      ...owner,
      type: "api_key",
      id: "key",
      keyScopeId: zentio.id,
      permissions: { artifact: ["read"] },
    } satisfies AuthenticatedActor;
    expect(
      await peopleData(
        Effect.runPromise(suggestPeople(new Request("http://drive.test/api/v1/people"), env, key)),
      ),
    ).toEqual([]);
  });
});

describe("sharing notifications", () => {
  let messages: { to: string[]; text: string }[];

  beforeEach(() => {
    messages = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      messages.push(readEmail(JSON.parse(String(init.body))));
      return new Response(null, { status: 200 });
    });
    env.RESEND_API_KEY = "re_test";
    env.EMAIL_FROM = "Otter Drive <noreply@example.com>";
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("emails one invitation per address and audits the document in its actual folder", async () => {
    const projects = await folder("Projects", "home_owner");
    publish("plan", projects.id, "Plan");
    const response = await Effect.runPromise(
      artifactSharing(
        body({
          emails: ["Sam@example.com", "sam@example.com"],
          role: "editor",
          message: "Please review",
        }),
        env,
        owner,
        "plan",
        ["people"],
      ),
    );
    expect(await response.json()).toMatchObject({ notified: true });
    expect(messages).toMatchObject([{ to: ["sam@example.com"] }]);
    expect(messages[0]!.text).toContain(`http://drive.test/${projects.slug}/a/plan`);
    expect(messages[0]!.text).toContain("Please review");
    const event = db.sqlite
      .prepare(
        `SELECT folder_id, resource_type, resource_id, json_extract(metadata_json, '$.driveId') AS drive,
        json_extract(metadata_json, '$.notified') AS notified FROM audit_event WHERE action = 'share.added'`,
      )
      .get();
    expect(event).toEqual({
      folder_id: projects.id,
      resource_type: "artifact",
      resource_id: "plan",
      drive: "home_owner",
      notified: 1,
    });
  });

  it("stops emailing past the daily limit but still shares", async () => {
    const projects = await folder("Projects", "home_owner");
    const results: SharingResponse[] = [];
    for (const from of [0, 20, 40]) {
      const emails = Array.from({ length: 20 }, (_, index) => `p${from + index}@example.com`);
      const response = await Effect.runPromise(
        folderSharing(body({ emails, role: "viewer" }), env, owner, projects.id, ["people"]),
      );
      results.push(readSharing(await response.json()));
    }
    expect(results.map((result) => result.notified)).toEqual([true, true, false]);
    expect(results[2]!.data.people).toHaveLength(60);
    expect(messages).toHaveLength(40);
  });
});

import { runDrive } from "./database";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { waitUntil } from "cloudflare:workers";
import { Database } from "./test-database";
import { deleteDraft } from "./artifacts/deletion";
import type { DatabaseSync } from "node:sqlite";
import { unzipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  artifactListResponseSchema,
  completeUploadResponseSchema,
  uploadSessionResponseSchema,
  artifactPreviewResponseSchema,
} from "@otter/contracts/drive";
import { createArtifact, listArtifacts } from "./artifacts/documents";
import {
  downloadArtifact,
  previewArtifact,
  readContent,
  versionArchive,
} from "./artifacts/versions";
import {
  completeMultipartFile,
  completeUpload,
  createUpload,
  uploadFile,
} from "./artifacts/uploads";
import { respond } from "./http";
import { driveStorage } from "./storage-backends";
import { signContentGrant, serveRawContent, startContentSession } from "./content";
import type { AuthenticatedActor, Env } from "./types";

const readArtifactListResponse = S.decodeUnknownSync(artifactListResponseSchema);
const readArtifactPreviewResponse = S.decodeUnknownSync(artifactPreviewResponseSchema);
const readCompleteUploadResponse = S.decodeUnknownSync(completeUploadResponseSchema);
const readUploadSessionResponse = S.decodeUnknownSync(uploadSessionResponseSchema);

vi.mock("cloudflare:workers", () => ({ waitUntil: vi.fn() }));
vi.mock("./thumbnails", () => ({
  generateThumbnail: vi.fn(() => Effect.succeed("thumbnail")),
}));

const databases: DatabaseSync[] = [];
afterEach(() => {
  databases.splice(0).forEach((db) => db.close());
  vi.useRealTimers();
  vi.clearAllMocks();
});

const actor: AuthenticatedActor = {
  type: "user",
  id: "user-1",
  name: "Test user",
  userId: "user-1",
  folderId: "org-1",
  roles: ["owner"],
  permissions: {},
};

async function hash(text: string) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

async function fixture() {
  const database = new Database();
  const db = database.sqlite;
  databases.push(db);
  db.exec(`INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES('user-1','Test','test@example.com',1,'2026-01-01','2026-01-01');
    INSERT INTO folder(id,name,slug,owner_user_id,kind,created_at,updated_at) VALUES('org-1','Test','test','user-1','personal','2026-01-01','2026-01-01');`);
  const objects = new Map<string, { text: string; contentType: string; sha256: string }>();
  const env = {
    APP_URL: "https://drive.otterware.app",
    CONTENT_URL: "https://usercontent.otterware.app",
    CONTENT_SIGNING_KEY: "test-content-key-at-least-thirty-two-characters",
    DB: database,
    ARTIFACTS: {
      delete: vi.fn(async (keys: string[]) => {
        keys.forEach((key) => objects.delete(key));
      }),
      get: vi.fn(async (key: string, options?: { range?: { offset: number; length: number } }) => {
        const object = objects.get(key);
        if (!object) return null;
        const range = options?.range;
        return {
          body: new Response(
            range ? object.text.slice(range.offset, range.offset + range.length) : object.text,
          ).body,
          size: new TextEncoder().encode(object.text).length,
          httpEtag: "etag",
          customMetadata: { sha256: object.sha256 },
        };
      }),
      head: vi.fn(async (key: string) => {
        const object = objects.get(key);
        return object
          ? {
              size: new TextEncoder().encode(object.text).length,
              customMetadata: { sha256: object.sha256 },
            }
          : null;
      }),
      put: vi.fn(
        async (
          key: string,
          body: BodyInit,
          options: {
            httpMetadata: { contentType: string };
            customMetadata: { sha256: string };
          },
        ) => {
          objects.set(key, {
            text: await new Response(body).text(),
            contentType: options.httpMetadata.contentType,
            sha256: options.customMetadata.sha256,
          });
        },
      ),
    },
  } as unknown as Env;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO artifact (id, folder_id, owner_user_id, created_by_actor_type, created_by_actor_id, slug, title, state, current_version_id, version_count, created_at, updated_at)
    VALUES ('artifact-1', 'org-1', 'user-1', 'user', 'user-1', 'roadmap', 'Roadmap', 'published', 'version-2', 2, ?, ?)`,
  ).run(now, now);
  for (const number of [1, 2]) {
    const files = [
      {
        path: "docs/README.md",
        contentType: "text/markdown",
        text: `# Version ${number}\n\n![Chart](images/chart.svg)`,
      },
      {
        path: "docs/images/chart.svg",
        contentType: "image/svg+xml",
        text: `<svg>Chart from version ${number}</svg>`,
      },
      {
        path: "files/report.pdf",
        contentType: "application/pdf",
        text: `Report from version ${number}`,
      },
    ];
    db.prepare(
      `INSERT INTO artifact_version (id, artifact_id, number, label, entry_path, created_at, created_by_user_id, created_by_name, file_count, byte_size, content_hash)
      VALUES (?, 'artifact-1', ?, 'Release', 'docs/README.md', ?, 'user-1', 'Test user', 3, ?, 'hash')`,
    ).run(
      `version-${number}`,
      number,
      now,
      files.reduce((sum, file) => sum + new TextEncoder().encode(file.text).length, 0),
    );
    for (const file of files) {
      const key = `versions/artifact-1/version-${number}/${file.path}`;
      const sha256 = await hash(file.text);
      objects.set(key, { ...file, sha256 });
      db.prepare(
        "INSERT INTO artifact_file (version_id, path, content_type, size, sha256, r2_key) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(
        `version-${number}`,
        file.path,
        file.contentType,
        new TextEncoder().encode(file.text).length,
        sha256,
        key,
      );
    }
  }
  const edited = "# Edited roadmap\n\n![Chart](images/chart.svg)";
  const file = {
    path: "docs/README.md",
    contentType: "text/markdown",
    size: new TextEncoder().encode(edited).length,
    sha256: await hash(edited),
  };
  async function create(baseVersion?: number, expectedCurrentVersion = 2, caller = actor) {
    return readUploadSessionResponse(
      await (
        await runDrive(
          env,
          createUpload(
            new Request("https://drive.otterware.app/api/v1/artifacts/roadmap/uploads", {
              method: "POST",
              body: JSON.stringify({
                label: "Edit",
                entryPath: file.path,
                expectedCurrentVersion,
                baseVersion,
                files: [file],
              }),
            }),
            env,
            caller,
            "roadmap",
          ),
        )
      ).json(),
    ).data;
  }
  function requestForFile(text = edited, path = file.path, sha256 = file.sha256) {
    const encodedPath = btoa(path).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
    const request = new Request("https://drive.otterware.app/api/v1/uploads/file", {
      method: "PUT",
      body: text,
      headers: {
        "content-length": String(new TextEncoder().encode(text).length),
        "x-content-sha256": sha256,
      },
    });
    return { request, encodedPath };
  }
  async function publish(baseVersion?: number) {
    const session = await create(baseVersion);
    const upload = requestForFile();
    await runDrive(env, uploadFile(upload.request, env, actor, session.id, upload.encodedPath));
    return readCompleteUploadResponse(
      await (await runDrive(env, completeUpload(env, actor, session.id))).json(),
    ).data;
  }
  async function draft() {
    await runDrive(
      env,
      createArtifact(
        new Request(env.APP_URL, {
          method: "POST",
          body: JSON.stringify({ title: "Test", slug: "test", entryPath: file.path }),
        }),
        env,
        actor,
      ),
    );
    const session = readUploadSessionResponse(
      await (
        await runDrive(
          env,
          createUpload(
            new Request(env.APP_URL, {
              method: "POST",
              body: JSON.stringify({ label: "Initial", entryPath: file.path, files: [file] }),
            }),
            env,
            actor,
            "test",
          ),
        )
      ).json(),
    ).data;
    const upload = requestForFile();
    await runDrive(env, uploadFile(upload.request, env, actor, session.id, upload.encodedPath));
    return session;
  }
  return { db, database, env, objects, create, publish, requestForFile, edited, draft };
}

describe("discarding unpublished versions", () => {
  it("deletes only the draft's storage, including partially received files", async () => {
    const { env, db, draft, objects } = await fixture();
    const before = [...objects.keys()];
    const session = await draft();
    expect(objects.size).toBe(before.length + 1);
    expect((await runDrive(env, deleteDraft(env, actor, session.artifactId))).status).toBe(204);
    await Promise.all(vi.mocked(waitUntil).mock.calls.map(([work]) => work));
    expect([...objects.keys()]).toEqual(before);
    expect(
      db.prepare("SELECT id FROM artifact_upload WHERE id = ?").get(session.id),
    ).toBeUndefined();
  });

  it("deletes stored keys even when a manifest lacks file metadata", async () => {
    const { env, db, draft, objects } = await fixture();
    const before = [...objects.keys()];
    const session = await draft();
    const key = [...objects.keys()].find((key) => !before.includes(key));
    db.prepare("UPDATE artifact_upload SET manifest_json = ? WHERE id = ?").run(
      JSON.stringify([{ r2Key: key }]),
      session.id,
    );
    await runDrive(env, deleteDraft(env, actor, session.artifactId));
    await Promise.all(vi.mocked(waitUntil).mock.calls.map(([work]) => work));
    expect([...objects.keys()]).toEqual(before);
  });

  it("stops cleanup if an unreadable entry might refer to the same object", async () => {
    const { env, db, draft, objects } = await fixture();
    const session = await draft();
    const key = [...objects.keys()].at(-1);
    db.prepare("UPDATE artifact_upload SET manifest_json = ? WHERE id = ?").run(
      JSON.stringify([{ r2Key: key }, { r2Key: key, storageBackendId: {} }]),
      session.id,
    );
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await runDrive(env, deleteDraft(env, actor, session.artifactId));
      await Promise.all(vi.mocked(waitUntil).mock.calls.map(([work]) => work));
      expect(env.ARTIFACTS.delete).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(
        "Draft storage cleanup failed",
        session.artifactId,
        expect.any(Error),
      );
    } finally {
      log.mockRestore();
    }
  });

  it("cleans up the remaining storage if one bucket is unavailable", async () => {
    const { env, db, draft, objects } = await fixture();
    const before = [...objects.keys()];
    const session = await draft();
    const row = db
      .prepare("SELECT manifest_json FROM artifact_upload WHERE id = ?")
      .get(session.id);
    const files = JSON.parse(String(row?.manifest_json));
    files.unshift({ ...files[0], storageBackendId: "disconnected", r2Key: "unreachable" });
    db.prepare("UPDATE artifact_upload SET manifest_json = ? WHERE id = ?").run(
      JSON.stringify(files),
      session.id,
    );
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await runDrive(env, deleteDraft(env, actor, session.artifactId));
      await Promise.all(vi.mocked(waitUntil).mock.calls.map(([work]) => work));
      expect([...objects.keys()]).toEqual(before);
      expect(log).toHaveBeenCalledWith(
        "Draft storage cleanup failed",
        session.artifactId,
        expect.objectContaining({ code: "storage_missing" }),
      );
    } finally {
      log.mockRestore();
    }
  });

  it.each([
    ["{", "Invalid upload manifest"],
    ["[{}]", "Missing key"],
  ])(
    "keeps an unreadable upload private and never publishes a partial version (%s)",
    async (manifest, reason) => {
      const { env, db, draft } = await fixture();
      const session = await draft();
      db.prepare("UPDATE artifact_upload SET manifest_json = ? WHERE id = ?").run(
        manifest,
        session.id,
      );
      await expect(
        runDrive(env, completeUpload(env, { ...actor, id: "someone-else" }, session.id)),
      ).rejects.toMatchObject({
        status: 404,
        code: "upload_not_found",
      });
      await expect(runDrive(env, completeUpload(env, actor, session.id))).rejects.toThrow(reason);
      expect(
        db.prepare("SELECT state FROM artifact WHERE id = ?").get(session.artifactId)?.state,
      ).toBe("draft");
    },
  );

  it("publishes only one immutable version when two completions race", async () => {
    const { env, db, database, draft } = await fixture();
    const session = await draft();
    const batch = database.batch.bind(database);
    vi.spyOn(database, "batch").mockImplementationOnce(async (statements) => {
      expect((await runDrive(env, completeUpload(env, actor, session.id))).status).toBe(201);
      return batch(statements);
    });
    await expect(runDrive(env, completeUpload(env, actor, session.id))).rejects.toMatchObject({
      status: 409,
      code: "version_conflict",
    });
    expect(
      db
        .prepare("SELECT number FROM artifact_version WHERE artifact_id = ?")
        .all(session.artifactId),
    ).toEqual([{ number: 1 }]);
  });

  it("keeps a document published between the access check and cleanup", async () => {
    const { env, db, database, draft, objects } = await fixture();
    const session = await draft();
    const batch = database.batch.bind(database);
    vi.spyOn(database, "batch").mockImplementationOnce(async (statements) => {
      await runDrive(env, completeUpload(env, actor, session.id));
      return batch(statements);
    });
    await expect(runDrive(env, deleteDraft(env, actor, session.artifactId))).rejects.toMatchObject({
      code: "not_a_draft",
    });
    expect(
      db.prepare("SELECT state FROM artifact WHERE id = ?").get(session.artifactId)?.state,
    ).toBe("published");
    expect(objects.size).toBe(7);
    expect(env.ARTIFACTS.delete).not.toHaveBeenCalled();
  });

  it.each([
    null,
    {},
    { parts: [null] },
    { parts: [{ partNumber: 1, etag: null }] },
    { parts: [{ partNumber: 2, etag: "part" }] },
  ])("refuses malformed receipts without completing storage (%j)", async (body) => {
    const { db, env, create, requestForFile } = await fixture();
    const session = await create();
    const row = db
      .prepare("SELECT manifest_json FROM artifact_upload WHERE id = ?")
      .get(session.id);
    const manifest = JSON.parse(String(row?.manifest_json));
    manifest[0].multipartUploadId = "multipart";
    db.prepare("UPDATE artifact_upload SET manifest_json = ? WHERE id = ?").run(
      JSON.stringify(manifest),
      session.id,
    );
    await expect(
      runDrive(
        env,
        completeMultipartFile(
          new Request(env.APP_URL, { method: "POST", body: JSON.stringify(body) }),
          env,
          actor,
          session.id,
          requestForFile().encodedPath,
        ),
      ),
    ).rejects.toMatchObject({ code: "invalid_parts" });
  });
});

describe("streaming a version archive", () => {
  const archive = (env: Env) =>
    runDrive(env, versionArchive(env, "roadmap", { id: "version-1", number: 1 }));

  it("reads on demand and finishes empty and multi-chunk members in order", async () => {
    const { env } = await fixture();
    const chunks = [new Uint8Array(), Uint8Array.of(1, 2), new Uint8Array(), Uint8Array.of(3)];
    const source = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const chunk = chunks.shift();
          if (chunk) controller.enqueue(chunk);
          else controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const get = vi.mocked(env.ARTIFACTS.get);
    get
      .mockResolvedValueOnce({ body: source } as R2ObjectBody)
      .mockResolvedValueOnce({ body: new Response("").body } as R2ObjectBody);
    const response = await archive(env);
    expect(get).not.toHaveBeenCalled();
    expect(response.headers.get("content-disposition")).toContain("roadmap-v1.zip");
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
    expect(Object.keys(files)).toEqual([
      "docs/README.md",
      "docs/images/chart.svg",
      "files/report.pdf",
    ]);
    expect(files["docs/README.md"]).toEqual(Uint8Array.of(1, 2, 3));
    expect(files["docs/images/chart.svg"]).toHaveLength(0);
    expect(new TextDecoder().decode(files["files/report.pdf"])).toBe("Report from version 1");
    expect(source.locked).toBe(false);
  });

  it("stops at backpressure and cancels the active reader without opening another file", async () => {
    const { env } = await fixture();
    const cancel = vi.fn();
    const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
      if (pull.mock.calls.length === 1) controller.enqueue(Uint8Array.of(1));
    });
    const source = new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 });
    const get = vi.mocked(env.ARTIFACTS.get);
    get.mockResolvedValueOnce({ body: source } as R2ObjectBody);
    const reader = (await archive(env)).body!.getReader();
    expect((await reader.read()).done).toBe(false);
    expect(pull).toHaveBeenCalledTimes(1);
    await reader.cancel("download stopped");
    expect(cancel).toHaveBeenCalledExactlyOnceWith("download stopped");
    expect(source.locked).toBe(false);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("interrupts a pending storage read when the download is cancelled", async () => {
    const { env } = await fixture();
    let started!: () => void;
    const reading = new Promise<void>((resolve) => {
      started = resolve;
    });
    const cancel = vi.fn();
    const source = new ReadableStream<Uint8Array>({ pull: started, cancel }, { highWaterMark: 0 });
    const get = vi.mocked(env.ARTIFACTS.get);
    get.mockResolvedValueOnce({ body: source } as R2ObjectBody);
    const reader = (await archive(env)).body!.getReader();
    const pending = reader.read();
    await reading;
    await reader.cancel("disconnect");
    expect(await pending).toMatchObject({ done: true });
    expect(cancel).toHaveBeenCalledExactlyOnceWith("disconnect");
    expect(source.locked).toBe(false);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("cancels a file that arrives after the download was cancelled", async () => {
    const { env } = await fixture();
    const cancel = vi.fn();
    const source = new ReadableStream<Uint8Array>({ cancel });
    const get = vi.mocked(env.ARTIFACTS.get);
    let deliver!: (object: R2ObjectBody) => void;
    get.mockReturnValueOnce(
      new Promise<R2ObjectBody>((resolve) => {
        deliver = resolve;
      }),
    );
    const reader = (await archive(env)).body!.getReader();
    const pending = reader.read();
    await vi.waitFor(() => expect(get).toHaveBeenCalledOnce());
    await reader.cancel("closed");
    deliver({ body: source } as R2ObjectBody);
    expect(await pending).toMatchObject({ done: true });
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledExactlyOnceWith("closed"));
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("propagates a storage error and releases the failed reader", async () => {
    const { env } = await fixture();
    const error = new Error("storage interrupted");
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(error);
      },
    });
    const get = vi.mocked(env.ARTIFACTS.get);
    get.mockResolvedValueOnce({ body: source } as R2ObjectBody);
    await expect((await archive(env)).arrayBuffer()).rejects.toBe(error);
    expect(source.locked).toBe(false);
    expect(get).toHaveBeenCalledTimes(1);
  });
});

describe("publishing document edits", () => {
  it("accepts a zero-byte PUT with no request stream only for an empty file", async () => {
    const { env, create, requestForFile } = await fixture();
    const path = "docs/README.md";
    const sha256 = await hash("");
    const request = () =>
      new Request(env.APP_URL, {
        method: "PUT",
        headers: { "content-length": "0", "x-content-sha256": sha256 },
      });
    const { encodedPath } = requestForFile();
    const nonempty = await create();
    await expect(
      runDrive(env, uploadFile(request(), env, actor, nonempty.id, encodedPath)),
    ).rejects.toMatchObject({ code: "body_required" });
    const session = readUploadSessionResponse(
      await (
        await runDrive(
          env,
          createUpload(
            new Request(env.APP_URL, {
              method: "POST",
              body: JSON.stringify({
                label: "Empty",
                entryPath: path,
                files: [{ path, contentType: "text/markdown", size: 0, sha256 }],
              }),
            }),
            env,
            actor,
            "roadmap",
          ),
        )
      ).json(),
    ).data;
    expect(
      (await runDrive(env, uploadFile(request(), env, actor, session.id, encodedPath))).status,
    ).toBe(204);
    const published = readCompleteUploadResponse(
      await (await runDrive(env, completeUpload(env, actor, session.id))).json(),
    );
    expect(published.data.version.byteSize).toBe(0);
  });

  it("preserves all companion files from the source version and leaves old versions intact", async () => {
    const { db, env, objects, create, requestForFile, edited } = await fixture();
    const before = [...objects.entries()].map(([key, object]) => [key, { ...object }]);
    const session = await create(1);
    expect(session.files.map((file) => file.path)).toEqual(["docs/README.md"]);
    const upload = requestForFile();
    await runDrive(env, uploadFile(upload.request, env, actor, session.id, upload.encodedPath));
    const published = readCompleteUploadResponse(
      await (await runDrive(env, completeUpload(env, actor, session.id))).json(),
    ).data;
    expect(published.version.number).toBe(3);
    expect(published.version.fileCount).toBe(3);
    expect(published.artifact.currentVersion?.number).toBe(3);
    const files = db
      .prepare("SELECT * FROM artifact_file WHERE version_id = ? ORDER BY path")
      .all(published.version.id);
    expect(files.map((file) => file.path)).toEqual([
      "docs/README.md",
      "docs/images/chart.svg",
      "files/report.pdf",
    ]);
    expect(
      files.every((file) =>
        String(file.r2_key).startsWith(`versions/artifact-1/${published.version.id}/`),
      ),
    ).toBe(true);
    for (const [key, object] of before) expect(objects.get(key as string)).toEqual(object);
    const image = await runDrive(
      env,
      readContent(
        new Request(
          "https://drive.otterware.app/api/v1/artifacts/roadmap/content?version=3&path=docs/images/chart.svg",
        ),
        env,
        actor,
        "roadmap",
      ),
    );
    expect(await image.text()).toBe("<svg>Chart from version 1</svg>");
    const archive = unzipSync(
      new Uint8Array(
        await (
          await runDrive(
            env,
            downloadArtifact(
              new Request(
                "https://drive.otterware.app/api/v1/artifacts/roadmap/download?version=3",
              ),
              env,
              actor,
              "roadmap",
            ),
          )
        ).arrayBuffer(),
      ),
    );
    expect(new TextDecoder().decode(archive["docs/README.md"])).toBe(edited);
    expect(new TextDecoder().decode(archive["files/report.pdf"])).toBe("Report from version 1");
  });

  it("keeps full-upload replacement semantics when no source version is supplied", async () => {
    const { publish } = await fixture();
    expect((await publish()).version.fileCount).toBe(1);
  });

  it("prevents clients from overwriting carried-forward files", async () => {
    const { create, env, requestForFile } = await fixture();
    const session = await create(2);
    const body = "<svg>Chart from version 2</svg>";
    const upload = requestForFile(body, "docs/images/chart.svg", await hash(body));
    await expect(
      runDrive(env, uploadFile(upload.request, env, actor, session.id, upload.encodedPath)),
    ).rejects.toMatchObject({ status: 404, code: "file_not_expected" });
  });

  it("rejects a nonexistent source version before copying files", async () => {
    const { create, env } = await fixture();
    await expect(create(999)).rejects.toMatchObject({
      status: 404,
      code: "version_not_found",
    });
    expect(env.ARTIFACTS.put).not.toHaveBeenCalled();
  });

  it("rejects stale saves and publishing after another writer completes a version", async () => {
    const { create, db, env, requestForFile } = await fixture();
    await expect(create(1, 1)).rejects.toMatchObject({
      status: 409,
      code: "version_conflict",
    });
    expect(env.ARTIFACTS.put).not.toHaveBeenCalled();
    const session = await create(1);
    const upload = requestForFile();
    await runDrive(env, uploadFile(upload.request, env, actor, session.id, upload.encodedPath));
    db.prepare("UPDATE artifact SET version_count = 3").run();
    await expect(runDrive(env, completeUpload(env, actor, session.id))).rejects.toMatchObject({
      status: 409,
      code: "version_conflict",
    });
    expect(db.prepare("SELECT COUNT(*) AS count FROM artifact_version").get()?.count).toBe(2);
  });

  it("denies edits to viewers and callers from another folder", async () => {
    const { create, env } = await fixture();
    await expect(create(1, 2, { ...actor, roles: ["viewer"] })).rejects.toMatchObject({
      status: 403,
    });
    await expect(create(1, 2, { ...actor, folderId: "other-org" })).rejects.toMatchObject({
      status: 404,
    });
    expect(env.ARTIFACTS.put).not.toHaveBeenCalled();
  });

  it("fails a save if a companion object is missing instead of publishing broken references", async () => {
    const { create, objects } = await fixture();
    objects.delete("versions/artifact-1/version-1/docs/images/chart.svg");
    await expect(create(1)).rejects.toMatchObject({
      status: 409,
      code: "base_file_missing",
    });
  });

  it("cleans up partially copied files if preparing an edit fails", async () => {
    const { create, objects, db, env } = await fixture();
    objects.delete("versions/artifact-1/version-1/files/report.pdf");
    const before = [...objects.keys()];
    await expect(create(1)).rejects.toMatchObject({ code: "base_file_missing" });
    expect(env.ARTIFACTS.put).toHaveBeenCalledOnce();
    expect([...objects.keys()]).toEqual(before);
    expect(db.prepare("SELECT COUNT(*) AS count FROM artifact_upload").get()?.count).toBe(0);
  });
});

describe("Markdown content sessions", () => {
  it("serves late resources after the initial grant expires, within the selected version", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-02T08:00:00Z"));
    const { env } = await fixture();
    const preview = readArtifactPreviewResponse(
      await (
        await runDrive(
          env,
          previewArtifact(
            new Request("https://drive.otterware.app/api/v1/artifacts/roadmap/preview?version=1"),
            env,
            actor,
            "roadmap",
          ),
        )
      ).json(),
    ).data;
    expect(preview.resourceBaseUrl).toBe(
      "https://usercontent.otterware.app/raw/a/artifact-1/version-1/",
    );
    const token = new URL(preview.url).pathname.split("/").pop()!;
    const session = await runDrive(env, startContentSession(new Request(preview.url), env, token));
    const cookie = session.headers.get("set-cookie")!.split(";")[0]!;
    vi.setSystemTime(new Date("2026-10-02T08:06:00Z"));
    await expect(
      runDrive(env, startContentSession(new Request(preview.url), env, token)),
    ).rejects.toMatchObject({
      code: "expired_grant",
    });
    const imageUrl = new URL("docs/images/chart.svg", preview.resourceBaseUrl);
    const request = new Request(imageUrl, { headers: { cookie } });
    expect(
      await (
        await runDrive(
          env,
          serveRawContent(request, env, "artifact-1", "version-1", "docs/images/chart.svg"),
        )
      ).text(),
    ).toBe("<svg>Chart from version 1</svg>");
    await expect(
      runDrive(
        env,
        serveRawContent(request, env, "artifact-1", "version-2", "docs/images/chart.svg"),
      ),
    ).rejects.toMatchObject({ status: 403 });
    vi.setSystemTime(new Date("2026-10-02T12:01:00Z"));
    await expect(
      runDrive(
        env,
        serveRawContent(request, env, "artifact-1", "version-1", "docs/images/chart.svg"),
      ),
    ).rejects.toMatchObject({ code: "expired_grant" });
  });
});

describe("an app reading documents in place", () => {
  const content = (env: Env, range?: string) =>
    runDrive(
      env,
      readContent(
        new Request(
          "https://drive.otterware.app/api/v1/artifacts/roadmap/content?version=1&path=files/report.pdf",
          range ? { headers: { range } } : {},
        ),
        env,
        actor,
        "roadmap",
      ),
    );

  it("streams the byte ranges a video player asks for", async () => {
    const { env } = await fixture();
    const whole = await content(env);
    expect(whole.status).toBe(200);
    expect(whole.headers.get("accept-ranges")).toBe("bytes");
    expect(await whole.text()).toBe("Report from version 1");
    const part = await content(env, "bytes=7-10");
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 7-10/21");
    expect(part.headers.get("content-length")).toBe("4");
    expect(await part.text()).toBe("from");
    expect((await content(env, "bytes=50-")).status).toBe(416);
  });

  it("lists documents with links that open them, when asked", async () => {
    const { env } = await fixture();
    const list = async (query: string) =>
      readArtifactListResponse(
        await (
          await runDrive(
            env,
            listArtifacts(
              new Request(`https://drive.otterware.app/api/v1/artifacts${query}`),
              env,
              actor,
            ),
          )
        ).json(),
      ).data;
    expect((await list(""))[0]?.preview).toBeUndefined();
    const preview = (await list("?preview=true"))[0]?.preview;
    expect(preview?.url).toMatch(/^https:\/\/usercontent\.otterware\.app\/raw\/session\//);
    expect(preview?.contentType).toBe("text/markdown");
    const token = new URL(preview!.url).pathname.split("/").pop()!;
    const session = await runDrive(env, startContentSession(new Request(preview!.url), env, token));
    expect(session.headers.get("location")).toBe(
      "https://usercontent.otterware.app/raw/a/artifact-1/version-2/docs/README.md",
    );
  });
});

describe("damaged stored JSON", () => {
  async function storageFixture() {
    const { db, env } = await fixture();
    db.exec(`INSERT INTO storage_backend
      (id, drive_id, name, provider, location_json, credentials_ciphertext, created_by_user_id, created_at)
      VALUES ('bad','org-1','Damaged','s3','{}','sealed','user-1','2026-01-01'),
      ('good','org-1','Working','gcs','{"provider":"gcs","bucket":"files","prefix":""}','sealed','user-1','2026-01-01')`);
    return (method: string, ...rest: string[]) =>
      runDrive(
        env,
        respond(
          driveStorage(
            new Request(env.APP_URL, {
              method,
              ...(method === "PATCH" ? { body: JSON.stringify({ name: "New name" }) } : {}),
            }),
            env,
            actor,
            actor.folderId,
            rest,
          ),
        ),
      );
  }

  it("omits only the storage connection with an unreadable location", async () => {
    const storage = await storageFixture();
    const response = await storage("GET");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { backends: [{ id: "good" }] } });
  });

  it("disconnects unused storage without reading its location", async () => {
    const storage = await storageFixture();
    expect((await storage("DELETE", "bad")).status).toBe(204);
  });

  it("reports an invalid location when rotating storage credentials", async () => {
    const storage = await storageFixture();
    const response = await storage("PATCH", "bad");
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "validation_error" } });
  });

  it.each([
    [null, null, 400, "validation_error"],
    ['{"artifact":["read"]}', '{"folderId":5}', 400, "validation_error"],
    ["{}", "{", 403, "access_revoked"],
  ] as const)(
    "checks key permissions %s before metadata %s",
    async (permissions, metadata, status, code) => {
      const { db, env } = await fixture();
      db.prepare(`INSERT INTO apikey(id,configId,referenceId,key,enabled,createdAt,updatedAt,permissions,metadata)
      VALUES('key','user','user-1','test',1,'2026-01-01','2026-01-01',?,?)`).run(
        permissions,
        metadata,
      );
      const token = await runDrive(
        env,
        signContentGrant(env, {
          principal: { userId: "user-1", keyId: "key" },
          artifactId: "artifact-1",
          versionId: "version-2",
          entryPath: "docs/README.md",
        }),
      );
      const response = await runDrive(
        env,
        respond(startContentSession(new Request(env.CONTENT_URL), env, token)),
      );
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ error: { code } });
    },
  );

  it("reports the manifest field for a pending upload owned by the caller", async () => {
    const { db, env, create, requestForFile } = await fixture();
    const session = await create();
    db.prepare("UPDATE artifact_upload SET manifest_json = ? WHERE id = ?").run("[{}]", session.id);
    const upload = requestForFile();
    const response = await runDrive(
      env,
      respond(uploadFile(upload.request, env, actor, session.id, upload.encodedPath)),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "validation_error", details: [{ path: [0, "path"] }] },
    });
  });
});

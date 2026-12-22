import { D1Client } from "@effect/sql-d1/D1Client";
import { runDrive } from "./database";
import * as Effect from "effect/Effect";
import { createLocalJWKSet, decodeJwt, jwtVerify } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createAuth } from "./auth";
import { waitUntil } from "cloudflare:workers";
import { audience, notifying, tellOtter, touchedBy, touchedByAnswer } from "./changes";
import { Database } from "./test-database";
import type { AuthenticatedActor, Env } from "./types";

vi.mock("cloudflare:workers", () => ({ waitUntil: vi.fn() }));

let db: Database, env: Env;
const now = "2026-01-01";
beforeEach(() => {
  db = new Database();
  env = {
    DB: db as unknown as D1Database,
    APP_URL: "http://drive.test",
    MAIL_AUTH_URL: "http://relay.test",
    BETTER_AUTH_SECRET: "test-secret-at-least-thirty-two-characters",
    OTTER_AUTH_URL: "http://issuer.test/v1/auth",
  } as Env;
  const run = (sql: string, ...values: (string | null)[]) => db.sqlite.prepare(sql).run(...values);
  // Each person's Otter account is `otter-<name>`.
  for (const id of ["owner", "member", "folder-guest", "doc-guest", "stranger"]) {
    run(
      "INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,1,?,?)",
      id,
      id,
      `${id}@example.com`,
      now,
      now,
    );
    run(
      "INSERT INTO account(id,accountId,providerId,userId,createdAt,updatedAt) VALUES(?,?,'otter',?,?,?)",
      `account-${id}`,
      `otter-${id}`,
      id,
      now,
      now,
    );
  }
  const folder = (id: string, parent: string | null, kind = "folder") =>
    run(
      "INSERT INTO folder(id,name,slug,owner_user_id,parent_id,kind,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
      id,
      id,
      id,
      "owner",
      parent,
      kind,
      now,
      now,
    );
  folder("team", null, "shared");
  folder("plans", "team");
  folder("q4", "plans");
  folder("other", null, "personal");
  run(
    "INSERT INTO drive_member(id,drive_id,email,user_id,role,created_at) VALUES('m1','team','member@example.com','member','editor',?)",
    now,
  );
  // Invited by email, with no account yet: nobody to tell.
  run(
    "INSERT INTO drive_member(id,drive_id,email,user_id,role,created_at) VALUES('m2','team','new@example.com',NULL,'viewer',?)",
    now,
  );
  run(
    "INSERT INTO share(id,folder_id,email,user_id,role,created_at,updated_at) VALUES('s1','plans','folder-guest@example.com','folder-guest','viewer',?,?)",
    now,
    now,
  );
  run(
    `INSERT INTO artifact(id,folder_id,owner_user_id,created_by_actor_type,created_by_actor_id,slug,title,state,version_count,created_at,updated_at)
     VALUES('doc','q4','owner','user','owner','roadmap','Roadmap','published',0,?,?)`,
    now,
    now,
  );
  run(
    "INSERT INTO share(id,artifact_id,email,user_id,role,created_at,updated_at) VALUES('s2','doc','doc-guest@example.com','doc-guest','viewer',?,?)",
    now,
    now,
  );
});
afterEach(() => {
  db.sqlite.close();
  vi.unstubAllGlobals();
});

const actor = { folderId: "q4" } as AuthenticatedActor;
const sorted = (list: string[]) => [...list].sort();
const run = (sql: string) => db.sqlite.exec(sql);

/** What the write tells the relay, once it's done. */
async function told(segments: string[], write: () => void, method = "PATCH") {
  const auth = createAuth(env, await runDrive(env, D1Client));
  const users: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.url.startsWith("http://relay.test")) {
      const token = request.headers.get("authorization")!.slice("Bearer ".length);
      users.push(...(decodeJwt(token).users as string[]));
    }
    return new Response(null, { status: 204 });
  });
  vi.mocked(waitUntil).mockClear();
  await runDrive(
    env,
    notifying(env, auth, actor, method, segments, () =>
      Effect.sync(() => {
        write();
        return Response.json({ data: {} });
      }),
    ),
  );
  for (const [promise] of vi.mocked(waitUntil).mock.calls) await promise;
  return sorted(users);
}

describe("who hears of a change", () => {
  it("everyone who sees a document: its drive, the folders above it, and its own sharing", async () => {
    expect(await told(["artifacts", "roadmap"], () => {})).toEqual([
      "otter-doc-guest",
      "otter-folder-guest",
      "otter-member",
      "otter-owner",
    ]);
  });

  it("who could see it before: a share taken away", async () => {
    expect(
      await told(["folders", "plans", "sharing"], () => run("DELETE FROM share WHERE id = 's1'")),
    ).toContain("otter-folder-guest");
  });

  it("who can see it after: a document moved by its slug, in the folder it's moved to", async () => {
    run(
      "INSERT INTO drive_member(id,drive_id,email,user_id,role,created_at) VALUES('m3','other','stranger@example.com','stranger','viewer','x')",
    );
    expect(
      await told(["artifacts", "roadmap", "move"], () =>
        run("UPDATE artifact SET folder_id = 'other' WHERE id = 'doc'"),
      ),
    ).toContain("otter-stranger");
  });

  it("a folder made, by the answer that names it; nothing for a read", async () => {
    const touched = await runDrive(env, touchedBy(actor, ["folders"]));
    await runDrive(env, touchedByAnswer(Response.json({ data: { id: "other" } }), touched));
    expect(await runDrive(env, audience(touched))).toEqual(["otter-owner"]);
    expect(await told(["artifacts", "roadmap"], () => {}, "GET")).toEqual([]);
  });

  it("the document the API would change, when a slug is also an id", async () => {
    run(
      `INSERT INTO artifact(id,folder_id,owner_user_id,created_by_actor_type,created_by_actor_id,slug,title,state,version_count,created_at,updated_at)
       VALUES('roadmap','other','owner','user','owner','elsewhere','Other','published',0,'x','x')`,
    );
    expect([
      ...(await runDrive(env, touchedBy(actor, ["artifacts", "roadmap"]))).artifacts,
    ]).toEqual(["doc"]);
  });

  it("what a share link opens, for the one accepting it", async () => {
    run(
      "INSERT INTO share_link(id,folder_id,token,role,created_at) VALUES('l1','plans','link-token','viewer','x')",
    );
    expect(
      sorted([...(await runDrive(env, touchedBy(actor, ["links", "link-token"]))).folders]),
    ).toEqual(["plans"]);
  });

  it("as many people as a drive has", async () => {
    for (let i = 0; i < 150; i++) {
      run(
        `INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES('u${i}','u','u${i}@example.com',1,'x','x');
         INSERT INTO account(id,accountId,providerId,userId,createdAt,updatedAt) VALUES('a${i}','otter-u${i}','otter','u${i}','x','x');
         INSERT INTO share(id,folder_id,email,user_id,role,created_at,updated_at) VALUES('s-u${i}','team','u${i}@example.com','u${i}','viewer','x','x');`,
      );
    }
    expect(await told(["folders", "team"], () => {})).toHaveLength(152);
  });
});

describe("telling Otter", () => {
  it("signs who to tell with Drive's own key, which the relay checks at /api/auth/jwks", async () => {
    const auth = createAuth(env, await runDrive(env, D1Client));
    const sent: Request[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo, init?: RequestInit) => {
      sent.push(new Request(input, init));
      return new Response(null, { status: 204 });
    });
    await runDrive(env, tellOtter(env, auth, ["otter-owner", "otter-member"]));
    // Drive's auth also reads Otter's sign-in discovery as it starts; only the relay matters here.
    const told = sent.filter((r) => r.url.startsWith("http://relay.test"));
    expect(told.map((r) => `${r.method} ${r.url}`)).toEqual(["POST http://relay.test/push/drive"]);
    const token = told[0]!.headers.get("authorization")!.slice("Bearer ".length);
    const keys = createLocalJWKSet(
      (await auth.api.getJwks()) as Parameters<typeof createLocalJWKSet>[0],
    );
    const { payload } = await jwtVerify(token, keys, {
      issuer: "http://drive.test",
      audience: "otter-relay",
    });
    expect(payload).toMatchObject({
      event: "otter.drive.changed",
      users: ["otter-owner", "otter-member"],
    });
  });

  it("tries every batch, then says which failed", async () => {
    const auth = createAuth(env, await runDrive(env, D1Client));
    let posts = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo) => {
      if (!String(input instanceof Request ? input.url : input).startsWith("http://relay.test"))
        return new Response(null, { status: 404 });
      posts += 1;
      return new Response(null, { status: posts === 1 ? 503 : 204 });
    });
    const many = Array.from({ length: 501 }, (_, i) => `otter-${i}`);
    await expect(runDrive(env, tellOtter(env, auth, many))).rejects.toThrow("answered 503");
    expect(posts).toBe(2);
  });

  it("has no token to give a signed-in session", async () => {
    const auth = createAuth(env, await runDrive(env, D1Client));
    const response = await auth.handler(new Request("http://drive.test/api/auth/token"));
    expect(response.status).toBe(404);
  });
});

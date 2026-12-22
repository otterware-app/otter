import * as Effect from "effect/Effect";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const { answers, seen } = vi.hoisted(() => {
  const seen: string[] = [];
  const answers = (...names: string[]) =>
    Object.fromEntries(
      names.map((name) => [
        name,
        (...args: unknown[]) => {
          const said = args.filter(
            (arg) => Array.isArray(arg) || ["string", "boolean"].includes(typeof arg),
          );
          seen.push([name, ...said.map((arg) => JSON.stringify(arg))].join(" "));
          return Effect.succeed(new Response(name));
        },
      ]),
    );
  return { answers, seen };
});

vi.mock("cloudflare:workers", () => ({ env: { APP_URL: "https://drive.test" } }));
vi.mock("#/server/auth", () => ({ createAuth: () => ({}) }));
vi.mock("#/server/actor", () => ({
  authenticate: (request: Request) =>
    Effect.sync(() => {
      seen.push("authenticate");
      if (request.headers.has("x-stranger")) throw new Error("stranger");
      return {
        id: "robin",
        type: "user",
        name: "Robin",
        userId: "robin",
        folderId: "home",
        roles: ["owner"],
        permissions: {},
      };
    }),
}));
vi.mock("#/server/changes", () => ({
  notifying: (
    _env: unknown,
    _auth: unknown,
    _actor: unknown,
    _method: string,
    _segments: string[],
    answer: () => Effect.Effect<Response, Error>,
  ) => {
    seen.push("notifying");
    return answer();
  },
}));
vi.mock("#/server/folders", () =>
  answers(
    "createFolder",
    "listFolders",
    "updateFolder",
    "deleteFolder",
    "driveMembers",
    "transferDrive",
  ),
);
vi.mock("#/server/artifacts/documents", () =>
  answers(
    "archiveArtifact",
    "createArtifact",
    "listArtifacts",
    "moveArtifact",
    "promoteVersion",
    "showArtifact",
    "updateArtifact",
  ),
);
vi.mock("#/server/artifacts/versions", () =>
  answers(
    "bootstrapArtifact",
    "downloadArtifact",
    "listFiles",
    "listVersions",
    "previewArtifact",
    "regenerateThumbnail",
    "readContent",
  ),
);
vi.mock("#/server/artifacts/uploads", () =>
  answers("completeUpload", "completeMultipartFile", "createUpload", "uploadFile"),
);
vi.mock("#/server/artifacts/deletion", () => answers("deleteDraft", "permanentlyDeleteArtifact"));
vi.mock("#/server/storage-backends", () => answers("driveStorage"));
vi.mock("#/server/sharing", () =>
  answers("acceptLink", "artifactSharing", "folderSharing", "sharedWithMe", "suggestPeople"),
);
vi.mock("#/server/public-links", () => answers("openLink"));

const { Route } = await import("./api.v1.$");

function ask(method: string, path: string, headers: Record<string, string> = {}) {
  const handlers = Route.options.server!.handlers as unknown as Record<
    string,
    (context: { request: Request }) => Promise<Response>
  >;
  const request = new Request(`https://drive.test/api/v1/${path}`, { method, headers });
  return (handlers[method] ?? handlers.GET!)({ request });
}

beforeEach(() => void seen.splice(0));

it.each([
  ["GET", "folders", "listFolders"],
  ["POST", "folders", "createFolder"],
  ["POST", "folders/f/owner", 'transferDrive "f"'],
  ["GET", "folders/f/members", 'driveMembers "f"'],
  ["PATCH", "folders/f/members/m/more", 'driveMembers "f" "m"'],
  ["DELETE", "folders/f/sharing/people/p", 'folderSharing "f" ["people","p"]'],
  ["PUT", "folders/f/sharing", 'folderSharing "f" []'],
  ["PATCH", "folders/f/storage/s", 'driveStorage "f" ["s"]'],
  ["PATCH", "folders/f", 'updateFolder "f"'],
  ["DELETE", "folders/f", 'deleteFolder "f"'],
  ["GET", "shared", "sharedWithMe"],
  ["GET", "people", "suggestPeople"],
  ["POST", "links/t", 'acceptLink "t"'],
  ["POST", "links/t/more", 'acceptLink "t"'],
  ["GET", "artifacts", "listArtifacts"],
  ["POST", "artifacts/", "createArtifact"],
  ["GET", "artifacts/a", 'showArtifact "a"'],
  ["GET", "artifacts/a%2Fb", 'showArtifact "a/b"'],
  ["PATCH", "artifacts/a", 'updateArtifact "a"'],
  ["DELETE", "artifacts/a", 'archiveArtifact "a"'],
  ["PUT", "artifacts/a/sharing/link", 'artifactSharing "a" ["link"]'],
  ["DELETE", "artifacts/a/draft", 'deleteDraft "a"'],
  ["POST", "artifacts/a/restore", 'archiveArtifact "a" true'],
  ["POST", "artifacts/a/move", 'moveArtifact "a"'],
  ["DELETE", "artifacts/a/permanent", 'permanentlyDeleteArtifact "a"'],
  ["GET", "artifacts/a/versions", 'listVersions "a"'],
  ["GET", "artifacts/a/versions/more", 'listVersions "a"'],
  ["GET", "artifacts/a/files", 'listFiles "a"'],
  ["GET", "artifacts/a/content", 'readContent "a"'],
  ["GET", "artifacts/a/download", 'downloadArtifact "a"'],
  ["GET", "artifacts/a/preview", 'previewArtifact "a"'],
  ["GET", "artifacts/a/bootstrap", 'bootstrapArtifact "a"'],
  ["POST", "artifacts/a/thumbnail", 'regenerateThumbnail "a"'],
  ["POST", "artifacts/a/uploads", 'createUpload "a"'],
  ["POST", "artifacts/a/promote", 'promoteVersion "a"'],
  ["PUT", "uploads/u/files/f", 'uploadFile "u" "f"'],
  ["POST", "uploads/u/files/f/complete", 'completeMultipartFile "u" "f"'],
  ["POST", "uploads/u/complete/more", 'completeUpload "u"'],
])("%s %s asks for %s", async (method, path, call) => {
  const response = await ask(method, path);
  expect(response.status).toBe(200);
  expect(seen).toEqual(["authenticate", "notifying", call]);
});

it.each([
  ["GET", ""],
  ["GET", "nope"],
  ["GET", "toString"],
  ["PUT", "folders"],
  ["GET", "folders/f"],
  ["GET", "folders/f/owner"],
  ["PATCH", "folders/f/owner"],
  ["DELETE", "folders/f/owner"],
  ["PATCH", "folders/f/anything/else"],
  ["DELETE", "folders/f/anything"],
  ["DELETE", "artifacts/a/draft/more"],
  ["DELETE", "artifacts/a/permanent/more"],
  ["PUT", "uploads/u/files/f/complete"],
  ["GET", "shared/more"],
  ["POST", "shared"],
  ["GET", "people/more"],
  ["GET", "links"],
  ["POST", "links"],
  ["POST", "me"],
  ["DELETE", "artifacts"],
  ["PUT", "artifacts/a"],
  ["GET", "artifacts/a/draft"],
  ["DELETE", "artifacts/a/versions"],
  ["GET", "artifacts/a/nope"],
  ["GET", "uploads"],
  ["POST", "uploads/u"],
  ["PUT", "uploads/u/files"],
  ["POST", "uploads/u/files/f"],
  ["POST", "auth-config"],
  ["HEAD", "artifacts"],
])("%s %s is no endpoint, once it knows who asks", async (method, path) => {
  const response = await ask(method, path);
  expect(response.status).toBe(404);
  if (method !== "HEAD")
    expect(await response.json()).toMatchObject({
      error: { code: "not_found", message: "API endpoint not found." },
    });
  expect(seen).toEqual(["authenticate", "notifying"]);
});

it("answers how to sign in and what a link shares to anyone", async () => {
  expect((await ask("GET", "auth-config/more")).status).toBe(200);
  expect(seen).toEqual([]);
  await ask("GET", "links/t/files/f");
  expect(seen).toEqual(['openLink "t" ["files","f"]']);
});

it("refuses a change another site makes with the user's cookie before it looks for who asks", async () => {
  const cookie = "session=1";
  const refused = await ask("POST", "nope", { cookie, origin: "https://elsewhere.test" });
  expect(refused.status).toBe(403);
  expect(seen).toEqual([]);
  await ask("POST", "artifacts", { cookie, origin: "https://drive.test" });
  expect(seen).toContain("createArtifact");
});

it("tells a stranger nothing about which endpoints exist", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await ask("GET", "nope", { "x-stranger": "1" });
  expect(seen).toEqual(["authenticate"]);
});

it("says who asks, and what they may do", async () => {
  expect(await (await ask("GET", "me/more")).json()).toEqual({
    data: {
      actor: { id: "robin", type: "user", name: "Robin" },
      userId: "robin",
      folderId: "home",
      organizationId: "home",
      roles: ["owner"],
      permissions: {},
    },
  });
});

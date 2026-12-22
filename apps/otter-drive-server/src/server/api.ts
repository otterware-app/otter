import type { SqlError } from "effect/sql/SqlError";
import type { D1Client } from "@effect/sql-d1/D1Client";
import * as Effect from "effect/Effect";
import { env } from "cloudflare:workers";
import type { AuthenticatedActor } from "./types";
import { deleteDraft, permanentlyDeleteArtifact } from "./artifacts/deletion";
import {
  archiveArtifact,
  createArtifact,
  listArtifacts,
  moveArtifact,
  promoteVersion,
  showArtifact,
  updateArtifact,
} from "./artifacts/documents";
import {
  completeMultipartFile,
  completeUpload,
  createUpload,
  uploadFile,
} from "./artifacts/uploads";
import {
  bootstrapArtifact,
  downloadArtifact,
  listFiles,
  listVersions,
  previewArtifact,
  readContent,
  regenerateThumbnail,
} from "./artifacts/versions";
import {
  createFolder,
  deleteFolder,
  driveMembers,
  listFolders,
  transferDrive,
  updateFolder,
} from "./folders";
import { HttpError, json } from "./http";
import { acceptLink, artifactSharing, folderSharing, sharedWithMe, suggestPeople } from "./sharing";
import { driveStorage } from "./storage-backends";
import type { Env } from "./types";

type ApiCall = {
  request: Request;
  actor: AuthenticatedActor;
  rest: string[];
};
type ApiRoute = [
  method: string,
  pattern: string,
  answer: (
    call: ApiCall,
    id: string,
    childId: string,
  ) => Effect.Effect<Response, Error | SqlError | HttpError, D1Client>,
];

type Caller = ApiCall["actor"];
type Answer = Effect.Effect<Response, Error | SqlError | HttpError, D1Client>;

const withRequest =
  (answer: (request: Request, env: Env, actor: Caller, id: string) => Answer): ApiRoute[2] =>
  ({ request, actor }, id) =>
    answer(request, env, actor, id);
const withoutRequest =
  (answer: (env: Env, actor: Caller, id: string) => Answer): ApiRoute[2] =>
  ({ actor }, id) =>
    answer(env, actor, id);
const withRest =
  (
    answer: (request: Request, env: Env, actor: Caller, id: string, rest: string[]) => Answer,
  ): ApiRoute[2] =>
  ({ request, actor, rest }, id) =>
    answer(request, env, actor, id, rest);
const withChild =
  (
    answer: (request: Request, env: Env, actor: Caller, id: string, child: string) => Answer,
  ): ApiRoute[2] =>
  ({ request, actor }, id, child) =>
    answer(request, env, actor, id, child);

const ROUTES_IN_ORDER: ApiRoute[] = [
  ["GET", "folders", ({ actor }) => listFolders(actor)],
  ["POST", "folders", ({ request, actor }) => createFolder(request, actor)],
  ["POST", "folders/:id/owner/*", ({ request, actor }, id) => transferDrive(request, actor, id)],
  [
    "ANY",
    "folders/:id/members/*",
    ({ request, actor, rest }, id) => driveMembers(request, actor, id, rest[0]),
  ],
  ["ANY", "folders/:id/sharing/*", withRest(folderSharing)],
  ["ANY", "folders/:id/storage/*", withRest(driveStorage)],
  ["PATCH", "folders/:id", ({ request, actor }, id) => updateFolder(request, actor, id)],
  ["DELETE", "folders/:id", ({ actor }, id) => deleteFolder(actor, id)],

  ["GET", "shared", withoutRequest(sharedWithMe)],
  ["GET", "people", ({ request, actor }) => suggestPeople(request, actor)],
  ["POST", "links/:token/*", ({ actor }, id) => acceptLink(actor, id)],
  ["GET", "me/*", ({ actor }) => Effect.succeed(whoAmI(actor))],

  ["GET", "artifacts", withRequest(listArtifacts)],
  ["POST", "artifacts", withRequest(createArtifact)],
  ["GET", "artifacts/:id", withoutRequest(showArtifact)],
  ["PATCH", "artifacts/:id", withRequest(updateArtifact)],
  ["DELETE", "artifacts/:id", withoutRequest(archiveArtifact)],
  ["ANY", "artifacts/:id/sharing/*", withRest(artifactSharing)],
  ["DELETE", "artifacts/:id/draft", withoutRequest(deleteDraft)],
  ["POST", "artifacts/:id/restore/*", ({ actor }, id) => archiveArtifact(env, actor, id, true)],
  ["POST", "artifacts/:id/move/*", withRequest(moveArtifact)],
  ["DELETE", "artifacts/:id/permanent", withoutRequest(permanentlyDeleteArtifact)],
  ["GET", "artifacts/:id/versions/*", ({ actor }, id) => listVersions(actor, id)],
  ["GET", "artifacts/:id/files/*", ({ request, actor }, id) => listFiles(request, actor, id)],
  ["GET", "artifacts/:id/content/*", withRequest(readContent)],
  ["GET", "artifacts/:id/download/*", withRequest(downloadArtifact)],
  ["GET", "artifacts/:id/preview/*", withRequest(previewArtifact)],
  ["GET", "artifacts/:id/bootstrap/*", withRequest(bootstrapArtifact)],
  ["POST", "artifacts/:id/thumbnail/*", withRequest(regenerateThumbnail)],
  ["POST", "artifacts/:id/uploads/*", withRequest(createUpload)],
  ["POST", "artifacts/:id/promote/*", withRequest(promoteVersion)],

  ["PUT", "uploads/:id/files/:file", withChild(uploadFile)],
  ["POST", "uploads/:id/files/:file/complete/*", withChild(completeMultipartFile)],
  ["POST", "uploads/:id/complete/*", withoutRequest(completeUpload)],
];

export const answerApi = Effect.fnUntraced(function* (
  request: Request,
  segments: string[],
  actor: ApiCall["actor"],
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  for (const [method, pattern, answer] of ROUTES_IN_ORDER) {
    if (method !== "ANY" && method !== request.method) continue;
    const match = matchPath(pattern, segments);
    if (match)
      return yield* answer({ request, actor, rest: match.rest }, match.ids[0]!, match.ids[1]!);
  }
  return yield* Effect.fail(new HttpError(404, "not_found", "API endpoint not found."));
});

function matchPath(pattern: string, segments: string[]) {
  const open = pattern.endsWith("/*");
  const parts = (open ? pattern.slice(0, -"/*".length) : pattern).split("/");
  if (segments.length < parts.length) return;
  if (!open && segments.length > parts.length) return;
  const isId = (part: string) => part.startsWith(":");
  if (!parts.every((part, index) => isId(part) || part === segments[index])) return;
  return {
    ids: segments.filter((_, index) => index < parts.length && isId(parts[index]!)),
    rest: segments.slice(parts.length),
  };
}

function whoAmI(actor: ApiCall["actor"]) {
  return json({
    data: {
      actor: { id: actor.id, type: actor.type, name: actor.name },
      userId: actor.userId,
      folderId: actor.folderId,
      organizationId: actor.folderId,
      roles: actor.roles,
      permissions: actor.permissions,
    },
  });
}

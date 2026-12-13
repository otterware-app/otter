import { sharingResponseSchema } from "@otter/contracts/drive";
import { canReadWithKey } from "./actor";
import { HttpError, json } from "./http";
import { describeSharing } from "./sharing/details";
import { addPeople } from "./sharing/invitations";
import { changeLink } from "./sharing/links";
import { changePerson } from "./sharing/people";
import { folderChain, loadFolderTarget, loadArtifactTarget, type Target } from "./sharing/target";
import type { AuthenticatedActor, Env } from "./types";

export { acceptLink } from "./sharing/links";
export { suggestPeople } from "./sharing/people";
export { sharedWithMe } from "./sharing/shared-with-me";
export { folderChain } from "./sharing/target";

async function respond(
  env: Env,
  actor: AuthenticatedActor,
  target: Target,
  extra: { notified?: boolean } = {},
) {
  return json(
    sharingResponseSchema.parse({
      data: await describeSharing(env, actor, target),
      ...extra,
    }),
  );
}

async function handle(
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  target: Target,
  rest: string[],
): Promise<Response> {
  const [section, entryId] = rest;
  if (!section && request.method === "GET") {
    if (!canReadWithKey(actor))
      throw new HttpError(403, "forbidden", "This API key does not have artifact:read permission.");
    return respond(env, actor, target);
  }
  if (actor.type !== "user") throw new HttpError(403, "forbidden", "Sign in to share documents.");

  const chain = await folderChain(env, target.folderId);
  const change = { env, actor, target, drive: chain.at(-1)! };
  if (section === "people" && !entryId && request.method === "POST") {
    const result = await addPeople(request, change);
    return respond(env, actor, target, result);
  }
  if (
    section === "people" &&
    entryId &&
    (request.method === "PATCH" || request.method === "DELETE")
  ) {
    const { removedSelf } = await changePerson(request, change, entryId);
    if (removedSelf) return new Response(null, { status: 204 });
    return respond(env, actor, target);
  }
  if (section === "link" && (request.method === "PUT" || request.method === "DELETE")) {
    await changeLink(request, change);
    return respond(env, actor, target);
  }
  throw new HttpError(404, "not_found", "API endpoint not found.");
}

/** `/folders/:id/sharing[/people[/:id]|/link]` */
export async function folderSharing(
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  folderId: string,
  rest: string[],
) {
  return handle(request, env, actor, await loadFolderTarget(env, actor, folderId), rest);
}

/** `/artifacts/:ref/sharing[/people[/:id]|/link]` */
export async function artifactSharing(
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
  rest: string[],
) {
  return handle(request, env, actor, await loadArtifactTarget(env, actor, reference), rest);
}

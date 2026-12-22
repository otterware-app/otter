import type { SqlError } from "effect/sql/SqlError";
import type { D1Client } from "@effect/sql-d1/D1Client";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { sharingResponseSchema } from "@otter/contracts/drive";
import { canReadWithKey } from "./actor";
import { HttpError, json } from "./http";
import { describeSharing } from "./sharing/details";
import { addPeople } from "./sharing/invitations";
import { changeLink } from "./sharing/links";
import { changePerson } from "./sharing/people";
import { folderChain, loadFolderTarget, loadArtifactTarget, type Target } from "./sharing/target";
import type { AuthenticatedActor, Env } from "./types";

const readSharingResponse = S.decodeUnknownEffect(sharingResponseSchema, { errors: "all" });

export { acceptLink } from "./sharing/links";
export { suggestPeople } from "./sharing/people";
export { sharedWithMe } from "./sharing/shared-with-me";
export { folderChain } from "./sharing/target";

const respond = Effect.fnUntraced(function* (
  env: Env,
  actor: AuthenticatedActor,
  target: Target,
  extra: { notified?: boolean } = {},
) {
  return json(
    yield* readSharingResponse({
      data: yield* describeSharing(env, actor, target),
      ...extra,
    }),
  );
});

const handle = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  target: Target,
  rest: string[],
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const [section, entryId] = rest;
  if (!section && request.method === "GET") {
    if (!canReadWithKey(actor))
      return yield* Effect.fail(
        new HttpError(403, "forbidden", "This API key does not have artifact:read permission."),
      );
    return yield* respond(env, actor, target);
  }
  if (actor.type !== "user")
    return yield* Effect.fail(new HttpError(403, "forbidden", "Sign in to share documents."));

  const chain = yield* folderChain(target.folderId);
  const change = { env, actor, target, drive: chain.at(-1)! };
  if (section === "people" && !entryId && request.method === "POST") {
    const result = yield* addPeople(request, change);
    return yield* respond(env, actor, target, result);
  }
  if (
    section === "people" &&
    entryId &&
    (request.method === "PATCH" || request.method === "DELETE")
  ) {
    const { removedSelf } = yield* changePerson(request, change, entryId);
    if (removedSelf) return new Response(null, { status: 204 });
    return yield* respond(env, actor, target);
  }
  if (section === "link" && (request.method === "PUT" || request.method === "DELETE")) {
    yield* changeLink(request, change);
    return yield* respond(env, actor, target);
  }
  return yield* Effect.fail(new HttpError(404, "not_found", "API endpoint not found."));
});

/** `/folders/:id/sharing[/people[/:id]|/link]` */
export const folderSharing = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  folderId: string,
  rest: string[],
) {
  return yield* handle(request, env, actor, yield* loadFolderTarget(actor, folderId), rest);
});

/** `/artifacts/:ref/sharing[/people[/:id]|/link]` */
export const artifactSharing = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
  rest: string[],
) {
  return yield* handle(request, env, actor, yield* loadArtifactTarget(actor, reference), rest);
});

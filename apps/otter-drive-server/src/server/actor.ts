import type { SqlError } from "effect/sql/SqlError";
import { D1Client } from "@effect/sql-d1/D1Client";
import * as S from "effect/Schema";
import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { decodeFirst } from "./database";
import type { OtterDriveAuth } from "./auth";
import { ensurePersonalDrive, folderAccess } from "./folders";
import { HttpError } from "./http";
import type { AuthenticatedActor } from "./types";

const IdRow = S.Struct({ id: S.String });

const readMetadata = S.decodeUnknownSync(
  S.NullishOr(S.Struct({ folderId: S.optional(S.NullOr(S.String)) })),
);

export const authenticate = Effect.fnUntraced(function* (
  request: Request,
  auth: OtterDriveAuth,
): Effect.fn.Return<AuthenticatedActor, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  let actor: Omit<AuthenticatedActor, "folderId" | "roles" | "ownerUserId">;
  const key = request.headers.get("x-api-key");
  if (key) {
    const result = yield* attempt(() =>
      auth.api.verifyApiKey({
        body: { key, configId: "user" },
      }),
    );
    if (!result.valid || !result.key)
      return yield* Effect.fail(new HttpError(401, "invalid_api_key", "The API key is invalid."));
    const apiKey = result.key;
    const user =
      yield* sql`SELECT id FROM user WHERE id=${apiKey.referenceId} AND coalesce(banned,0)=0`.pipe(
        decodeFirst(IdRow),
      );
    if (!user)
      return yield* Effect.fail(new HttpError(401, "invalid_api_key", "The API key is invalid."));
    const metadata = yield* evaluate(() => readMetadata(apiKey.metadata));
    actor = {
      type: "api_key",
      id: result.key.id,
      name: result.key.name ?? "API key",
      userId: apiKey.referenceId,
      permissions: result.key.permissions ?? {},
      keyScopeId: metadata?.folderId ?? null,
    };
  } else {
    const session = yield* attempt(() => auth.api.getSession({ headers: request.headers }));
    if (!session)
      return yield* Effect.fail(
        new HttpError(401, "unauthenticated", "Please log in to Otter Drive."),
      );
    actor = {
      type: "user",
      id: session.user.id,
      name: session.user.name || session.user.email,
      userId: session.user.id,
      permissions: {},
      keyScopeId: null,
    };
  }
  yield* ensurePersonalDrive(actor.userId!);
  let folderId =
    request.headers.get("x-otterdrive-folder") ??
    request.headers.get("x-otterdrive-organization") ??
    request.headers.get("x-otterware-organization") ??
    actor.keyScopeId;
  if (!folderId) {
    const personal =
      yield* sql`SELECT id FROM folder WHERE owner_user_id=${actor.userId} AND kind='personal'`.pipe(
        decodeFirst(IdRow),
      );
    folderId = personal!.id;
  }
  const access = yield* folderAccess(actor.userId!, folderId, actor.keyScopeId);
  return {
    ...actor,
    folderId,
    roles: [access.role],
    ownerUserId: access.ownerUserId,
  };
});

export function assertCanWrite(
  actor: AuthenticatedActor,
  action: "create" | "update" | "archive" = "update",
): void {
  if (actor.type === "api_key" && !actor.permissions.artifact?.includes(action))
    throw new HttpError(
      403,
      "forbidden",
      `This API key does not have artifact:${action} permission.`,
    );
  if (!actor.roles.some((role) => ["owner", "editor"].includes(role)))
    throw new HttpError(403, "forbidden", "You need edit access to modify documents.");
}
export function canReadWithKey(actor: AuthenticatedActor): boolean {
  return actor.type !== "api_key" || actor.permissions.artifact?.includes("read") === true;
}
export function assertCanPermanentlyDelete(actor: AuthenticatedActor): void {
  if (actor.type !== "user" || !actor.roles.includes("owner"))
    throw new HttpError(403, "forbidden", "Only the drive owner can permanently delete documents.");
}

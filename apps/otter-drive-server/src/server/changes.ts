import type { SqlError } from "effect/sql/SqlError";
import { D1Client } from "@effect/sql-d1/D1Client";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { waitUntil } from "cloudflare:workers";
import { decodeFirst, decodeRows } from "./database";
import type { OtterDriveAuth } from "./auth";
import type { AuthenticatedActor, Env } from "./types";

const IdRow = S.Struct({ id: S.String });
const LinkTargetRow = S.Struct({ folder_id: S.NullOr(S.String), artifact_id: S.NullOr(S.String) });
const FolderIdRow = S.Struct({ folder_id: S.String });
const AccountIdRow = S.Struct({ accountId: S.String });

const id = S.optional(S.String).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined))));
const readChange = S.decodeUnknownOption(
  S.Struct({
    data: S.Struct({
      id,
      artifact: S.optional(S.Struct({ id })).pipe(
        S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
      ),
    }),
  }),
);

/** What a write touched: the folders and documents whose people hear of it. */
export type Touched = { folders: Set<string>; artifacts: Set<string> };

/**
 * Runs a write through the API and, once it succeeded, tells Otter's relay
 * whose apps should refresh: everyone who could see what it touched before,
 * and everyone who can after (someone it removed, a folder a document left).
 * Working that out or telling the relay never fails the write.
 */
export const notifying = Effect.fnUntraced(function* (
  env: Env,
  auth: OtterDriveAuth,
  actor: AuthenticatedActor,
  method: string,
  segments: string[],
  write: () => Effect.Effect<Response, Error | SqlError, D1Client>,
): Effect.fn.Return<Response, Error | SqlError, D1Client> {
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return yield* write();
  // A file of an upload changes nothing anyone sees until the upload completes.
  if (segments[0] === "uploads" && segments[2] === "files") return yield* write();
  const touched = yield* touchedBy(actor, segments).pipe(Effect.catch(failed(empty())));
  const before = yield* audience(touched).pipe(Effect.catch(failed<string[]>([])));
  const response = yield* write();
  if (!response.ok) return response;
  const named =
    (segments[0] === "folders" && !segments[1]) ||
    (segments[0] === "uploads" && segments[2] === "complete")
      ? response.clone()
      : null;
  waitUntil(
    Effect.runPromiseWith(yield* Effect.context<D1Client>())(
      Effect.gen(function* () {
        if (named) yield* touchedByAnswer(named, touched);
        const after = yield* audience(touched);
        yield* tellOtter(env, auth, [...new Set([...before, ...after])]);
      }).pipe(Effect.catch(failed(undefined))),
    ),
  );
  return response;
});

const empty = (): Touched => ({ folders: new Set(), artifacts: new Set() });

const failed =
  <T>(value: T) =>
  (error: unknown) => {
    console.error("Could not tell Otter of a change", error);
    return Effect.succeed(value);
  };

/**
 * What a write is about, from its path: a folder (with its sharing, members
 * and owner), a document (as the API finds it: by id or slug in the actor's
 * folder, else by id), or what a share link opens.
 */
export const touchedBy = Effect.fnUntraced(function* (
  actor: AuthenticatedActor,
  segments: string[],
): Effect.fn.Return<Touched, Error | SqlError, D1Client> {
  const sql = yield* D1Client;

  const touched = empty();
  const [kind, reference] = segments;
  if (!reference) return touched;
  if (kind === "folders") touched.folders.add(reference);
  if (kind === "artifacts") {
    // The same queries as artifactRow, so the same document.
    const row =
      (yield* sql`SELECT id FROM artifact WHERE folder_id = ${actor.folderId} AND (id = ${reference} OR slug = ${reference}) LIMIT 1`.pipe(
        decodeFirst(IdRow),
      )) ?? (yield* sql`SELECT id FROM artifact WHERE id = ${reference}`.pipe(decodeFirst(IdRow)));
    if (row) touched.artifacts.add(row.id);
  }
  if (kind === "links") {
    const link =
      yield* sql`SELECT folder_id, artifact_id FROM share_link WHERE token = ${reference}`.pipe(
        decodeFirst(LinkTargetRow),
      );
    if (link?.folder_id) touched.folders.add(link.folder_id);
    if (link?.artifact_id) touched.artifacts.add(link.artifact_id);
  }
  return touched;
});

/** What a write's answer names: a folder just made, or a document just published. */
export const touchedByAnswer = Effect.fnUntraced(function* (
  response: Response,
  touched: Touched,
): Effect.fn.Return<void, Error> {
  const answer = yield* attempt(() => response.clone().json()).pipe(
    Effect.catch(() => Effect.succeed(null)),
  );
  const body = Option.getOrUndefined(readChange(answer));
  if (body?.data?.artifact?.id) touched.artifacts.add(body.data.artifact.id);
  else if (body?.data?.id) touched.folders.add(body.data.id);
});

/**
 * Everyone who can see what was touched now, as their Otter accounts: each
 * folder's drive owner and members, whoever it (or a folder above it) is
 * shared with, and whoever a document is shared with on its own; a document
 * counts in the folder it is in at the time.
 */
export const audience = Effect.fnUntraced(function* (
  touched: Touched,
): Effect.fn.Return<string[], Error | SqlError, D1Client> {
  const sql = yield* D1Client;

  const accounts = new Set<string>();
  const add = (rows: { accountId: string }[]) => rows.forEach((row) => accounts.add(row.accountId));
  const folders = new Set(touched.folders);
  for (const id of touched.artifacts) {
    const row = yield* sql`SELECT folder_id FROM artifact WHERE id = ${id}`.pipe(
      decodeFirst(FolderIdRow),
    );
    if (row) folders.add(row.folder_id);
    const shared = yield* sql`SELECT a.accountId FROM share s JOIN account a ON a.userId = s.user_id
       WHERE s.artifact_id = ${id} AND a.providerId = 'otter'`.pipe(decodeRows(AccountIdRow));
    add(shared);
  }
  for (const id of folders) {
    const people = yield* sql`WITH RECURSIVE up(id, parent_id, owner_user_id) AS (
         SELECT id, parent_id, owner_user_id FROM folder WHERE id = ${id}
         UNION ALL SELECT f.id, f.parent_id, f.owner_user_id FROM folder f JOIN up ON f.id = up.parent_id
       ), people(user_id) AS (
         SELECT owner_user_id FROM up WHERE parent_id IS NULL
         UNION SELECT m.user_id FROM drive_member m JOIN up ON m.drive_id = up.id WHERE up.parent_id IS NULL
         UNION SELECT s.user_id FROM share s JOIN up ON s.folder_id = up.id
       )
       SELECT a.accountId FROM people p JOIN account a ON a.userId = p.user_id
       WHERE a.providerId = 'otter'`.pipe(decodeRows(AccountIdRow));
    add(people);
  }
  return [...accounts];
});

/** As many accounts as the relay takes in one message. */
const AT_ONCE = 500;

/**
 * Tells Otter's relay that Drive changed for these Otter accounts, signed
 * with Drive's own key (checked at /api/auth/jwks): their apps refresh what
 * they show. Says nothing of what changed.
 */
export const tellOtter = Effect.fnUntraced(function* (
  env: Env,
  auth: OtterDriveAuth,
  users: string[],
): Effect.fn.Return<void, Error> {
  const failures: string[] = [];
  for (let start = 0; start < users.length; start += AT_ONCE) {
    const now = Math.floor(Date.now() / 1000);
    const { token } = yield* attempt(() =>
      auth.api.signJWT({
        body: {
          payload: {
            iss: env.APP_URL,
            aud: "otter-relay",
            iat: now,
            exp: now + 60,
            jti: crypto.randomUUID(),
            event: "otter.drive.changed",
            users: users.slice(start, start + AT_ONCE),
          },
        },
      }),
    );
    // Each batch is tried, whatever happened to the one before.
    const response = yield* attempt((signal) =>
      fetch(`${env.MAIL_AUTH_URL}/push/drive`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        signal,
      }),
    ).pipe(
      Effect.timeout(10000),
      Effect.catch((error) => Effect.succeed(error)),
    );
    if (!(response instanceof Response)) failures.push(String(response));
    else if (!response.ok) failures.push(`answered ${response.status}`);
  }
  if (failures.length)
    return yield* Effect.fail(new Error(`Otter's relay: ${failures.join("; ")}`));
});

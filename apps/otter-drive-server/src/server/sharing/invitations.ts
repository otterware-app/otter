import type { SqlError } from "effect/sql/SqlError";
import { D1Client } from "@effect/sql-d1/D1Client";
import * as S from "effect/Schema";
import { evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import {
  createSharesInputSchema,
  type CreateSharesInput,
  type ShareRole,
} from "@otter/contracts/drive";
import { waitUntil } from "cloudflare:workers";
import { decodeFirst, decodeRows } from "../database";
import { folderSlug } from "../artifacts/records";
import { sendShareEmail } from "../email";
import { HttpError, requestBody } from "../http";
import type { Env } from "../types";
import { assertCanShare, audit, type SharingChange } from "./permissions";
import { resourceColumn, type Target } from "./target";

const EmailRow = S.Struct({ email: S.String });
const IdEmailRow = S.Struct({ id: S.String, email: S.String });
const CountRow = S.Struct({ count: S.Number });

const readCreateSharesInput = requestBody(createSharesInputSchema);

const DAILY_SHARE_EMAILS = 50;

export const addPeople = Effect.fnUntraced(function* (request: Request, change: SharingChange) {
  const sql = yield* D1Client;

  const { actor, drive } = change;
  yield* evaluate(() => assertCanShare(change));
  const input = yield* readCreateSharesInput(request);
  const emails = [...new Set(input.emails.map((email) => email.toLowerCase()))];
  const owner = yield* sql`SELECT email FROM user WHERE id = ${drive.owner_user_id}`.pipe(
    decodeFirst(EmailRow),
  );
  const ownerEmail = owner?.email.toLowerCase();
  if (ownerEmail && emails.includes(ownerEmail))
    return yield* Effect.fail(new HttpError(400, "owner", `${ownerEmail} owns this already.`));
  const self = yield* sql`SELECT email FROM user WHERE id = ${actor.userId}`.pipe(
    decodeFirst(EmailRow),
  );
  // Editors who joined through a link cannot grant themselves permanent access.
  if (self && emails.includes(self.email.toLowerCase()))
    return yield* Effect.fail(new HttpError(400, "self", "You can’t add yourself."));

  yield* grantAccess(change, emails, input.role);
  return yield* notifyPeople(change, { ...input, emails }, self?.email ?? null);
});

const grantAccess = Effect.fnUntraced(function* (
  { actor, drive, target }: SharingChange,
  emails: string[],
  role: ShareRole,
) {
  const sql = yield* D1Client;

  const users = yield* sql`SELECT id, lower(email) AS email FROM user
      WHERE lower(email) IN ${sql.in(emails)} AND emailVerified = 1`.pipe(decodeRows(IdEmailRow));
  const userIds = new Map(users.map((user) => [user.email, user.id]));
  const now = new Date().toISOString();
  const statements = emails.map((email) => {
    if (target.isDrive)
      return sql`INSERT INTO drive_member(id,drive_id,email,user_id,role,created_at)
         VALUES(${crypto.randomUUID()},${drive.id},${email},${userIds.get(email) ?? null},${role},${now})
         ON CONFLICT(drive_id,email) DO UPDATE SET role=excluded.role`;
    const column = resourceColumn(target);
    // A named invitation survives revocation of a link the recipient used earlier.
    return sql`INSERT INTO share
         (id, folder_id, artifact_id, email, user_id, role, link_id,
          created_by_user_id, created_at, updated_at)
       VALUES (${crypto.randomUUID()}, ${target.type === "folder" ? target.id : null}, ${target.type === "artifact" ? target.id : null}, ${email}, ${userIds.get(email) ?? null}, ${role}, NULL, ${actor.userId}, ${now}, ${now})
       ON CONFLICT(${sql(column)}, email) WHERE ${sql(column)} IS NOT NULL
       DO UPDATE SET role = excluded.role, link_id = NULL,
         user_id = coalesce(share.user_id, excluded.user_id),
         updated_at = excluded.updated_at`;
  });
  yield* sql.batch(statements);
});

const resourceUrl = Effect.fnUntraced(function* (
  env: Env,
  target: Target,
): Effect.fn.Return<string, Error | SqlError | HttpError, D1Client> {
  if (target.type === "folder")
    return new URL(`/home?folder=${encodeURIComponent(target.id)}`, env.APP_URL).toString();
  return new URL(`/${yield* folderSlug(target.folderId)}/a/${target.slug}`, env.APP_URL).toString();
});

const notifyPeople = Effect.fnUntraced(function* (
  change: SharingChange,
  { emails, role, notify, message }: CreateSharesInput,
  sharerEmail: string | null,
) {
  const sql = yield* D1Client;

  const { env, actor, target } = change;
  // The email budget applies to the whole invitation, independently of granting access.
  const sent =
    yield* sql`SELECT coalesce(sum(json_extract(metadata_json, '$.notified')), 0) AS count
       FROM audit_event
      WHERE actor_id = ${actor.id} AND action = 'share.added' AND created_at > ${new Date(Date.now() - 24 * 60 * 60 * 1_000).toISOString()}`.pipe(
      decodeFirst(CountRow),
    );
  const notified = Boolean(
    notify &&
    env.RESEND_API_KEY &&
    env.EMAIL_FROM &&
    (sent?.count ?? 0) + emails.length <= DAILY_SHARE_EMAILS,
  );
  yield* audit(change, "share.added", {
    emails,
    role,
    notified: notified ? emails.length : 0,
  });

  if (!notified) return { notified };
  const url = yield* resourceUrl(env, target);
  for (const email of emails)
    waitUntil(
      Effect.runPromise(
        sendShareEmail(env, {
          recipient: email,
          sharerName: actor.name,
          sharerEmail,
          title: target.name,
          kind: target.isDrive ? "shared drive" : target.type === "folder" ? "folder" : "document",
          role,
          url,
          message: message ?? null,
        }).pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              console.error("Could not send a sharing email.", error);
            }),
          ),
        ),
      ),
    );
  return { notified };
});

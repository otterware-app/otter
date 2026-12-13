import {
  createSharesInputSchema,
  type CreateSharesInput,
  type ShareRole,
} from "@otter/contracts/drive";
import { waitUntil } from "cloudflare:workers";
import { folderSlug } from "../artifacts/records";
import { sendShareEmail } from "../email";
import { HttpError, parseJson } from "../http";
import type { Env } from "../types";
import { assertCanShare, audit, type SharingChange } from "./permissions";
import { placeholders, resourceColumn, type Target } from "./target";

const DAILY_SHARE_EMAILS = 50;

export async function addPeople(request: Request, change: SharingChange) {
  const { env, actor, drive } = change;
  assertCanShare(change);
  const input = createSharesInputSchema.parse(await parseJson(request));
  const emails = [...new Set(input.emails.map((email) => email.toLowerCase()))];
  const owner = await env.DB.prepare("SELECT email FROM user WHERE id = ?")
    .bind(drive.owner_user_id)
    .first<{ email: string }>();
  const ownerEmail = owner?.email.toLowerCase();
  if (ownerEmail && emails.includes(ownerEmail))
    throw new HttpError(400, "owner", `${ownerEmail} owns this already.`);
  const self = await env.DB.prepare("SELECT email FROM user WHERE id = ?")
    .bind(actor.userId)
    .first<{ email: string }>();
  // Editors who joined through a link cannot grant themselves permanent access.
  if (self && emails.includes(self.email.toLowerCase()))
    throw new HttpError(400, "self", "You can’t add yourself.");

  await grantAccess(change, emails, input.role);
  return notifyPeople(change, { ...input, emails }, self?.email ?? null);
}

async function grantAccess(
  { env, actor, drive, target }: SharingChange,
  emails: string[],
  role: ShareRole,
) {
  const users = await env.DB.prepare(
    `SELECT id, lower(email) AS email FROM user
      WHERE lower(email) IN (${placeholders(emails)}) AND emailVerified = 1`,
  )
    .bind(...emails)
    .all<{ id: string; email: string }>();
  const userIds = new Map(users.results.map((user) => [user.email, user.id]));
  const now = new Date().toISOString();
  const statements = emails.map((email) => {
    if (target.isDrive)
      return env.DB.prepare(
        `INSERT INTO drive_member(id,drive_id,email,user_id,role,created_at)
         VALUES(?,?,?,?,?,?)
         ON CONFLICT(drive_id,email) DO UPDATE SET role=excluded.role`,
      ).bind(crypto.randomUUID(), drive.id, email, userIds.get(email) ?? null, role, now);
    const column = resourceColumn(target);
    // A named invitation survives revocation of a link the recipient used earlier.
    return env.DB.prepare(
      `INSERT INTO share
         (id, folder_id, artifact_id, email, user_id, role, link_id,
          created_by_user_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
       ON CONFLICT(${column}, email) WHERE ${column} IS NOT NULL
       DO UPDATE SET role = excluded.role, link_id = NULL,
         user_id = coalesce(share.user_id, excluded.user_id),
         updated_at = excluded.updated_at`,
    ).bind(
      crypto.randomUUID(),
      target.type === "folder" ? target.id : null,
      target.type === "artifact" ? target.id : null,
      email,
      userIds.get(email) ?? null,
      role,
      actor.userId,
      now,
      now,
    );
  });
  await env.DB.batch(statements);
}

async function resourceUrl(env: Env, target: Target): Promise<string> {
  if (target.type === "folder")
    return new URL(`/home?folder=${encodeURIComponent(target.id)}`, env.APP_URL).toString();
  return new URL(
    `/${await folderSlug(env, target.folderId)}/a/${target.slug}`,
    env.APP_URL,
  ).toString();
}

async function notifyPeople(
  change: SharingChange,
  { emails, role, notify, message }: CreateSharesInput,
  sharerEmail: string | null,
) {
  const { env, actor, target } = change;
  // The email budget applies to the whole invitation, independently of granting access.
  const sent = await env.DB.prepare(
    `SELECT coalesce(sum(json_extract(metadata_json, '$.notified')), 0) AS count
       FROM audit_event
      WHERE actor_id = ? AND action = 'share.added' AND created_at > ?`,
  )
    .bind(actor.id, new Date(Date.now() - 24 * 60 * 60 * 1_000).toISOString())
    .first<{ count: number }>();
  const notified = Boolean(
    notify &&
    env.RESEND_API_KEY &&
    env.EMAIL_FROM &&
    (sent?.count ?? 0) + emails.length <= DAILY_SHARE_EMAILS,
  );
  await audit(change, "share.added", {
    emails,
    role,
    notified: notified ? emails.length : 0,
  });

  if (!notified) return { notified };
  const url = await resourceUrl(env, target);
  for (const email of emails)
    waitUntil(
      sendShareEmail(env, {
        recipient: email,
        sharerName: actor.name,
        sharerEmail,
        title: target.name,
        kind: target.isDrive ? "shared drive" : target.type === "folder" ? "folder" : "document",
        role,
        url,
        message: message ?? null,
      }).catch((error: unknown) => {
        console.error("Could not send a sharing email.", error);
      }),
    );
  return { notified };
}

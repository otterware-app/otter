import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { roleRank } from "../access";
import type { FolderRow } from "../folders";
import { HttpError } from "../http";
import type { AuthenticatedActor, Env } from "../types";
import type { Target } from "./target";

export interface SharingChange {
  env: Env;
  actor: AuthenticatedActor;
  target: Target;
  drive: FolderRow;
}

export function canShare(actor: AuthenticatedActor, target: Target, drive: FolderRow): boolean {
  if (actor.type !== "user") return false;
  if (target.isDrive) return drive.kind === "shared" && target.role === "owner";
  return roleRank(target.role) >= roleRank("editor");
}

export function assertCanShare({ actor, target, drive }: SharingChange) {
  if (canShare(actor, target, drive)) return;
  if (target.isDrive && drive.kind === "personal")
    throw new HttpError(
      400,
      "personal_drive",
      "Your personal drive is private. Share its folders and documents instead.",
    );
  throw new HttpError(
    403,
    "forbidden",
    target.isDrive
      ? "Only the shared drive owner can manage its members."
      : "You need edit access to share this.",
  );
}

export const audit = Effect.fnUntraced(function* (
  { env, actor, target, drive }: SharingChange,
  action: string,
  metadata: object,
) {
  yield* attempt(() =>
    env.DB.prepare(
      `INSERT INTO audit_event
      (id, folder_id, actor_type, actor_id, actor_name, action, resource_type, resource_id, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        crypto.randomUUID(),
        target.folderId,
        actor.type,
        actor.id,
        actor.name,
        action,
        target.type,
        target.id,
        JSON.stringify({ driveId: drive.id, ...metadata }),
        new Date().toISOString(),
      )
      .run(),
  );
});

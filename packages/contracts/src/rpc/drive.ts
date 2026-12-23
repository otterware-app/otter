import * as S from "effect/Schema";
import { Rpc, RpcGroup } from "effect/rpc";
import { array } from "./schema.ts";
import { RequestFailure } from "../failures.ts";
import {
  folderSchema,
  sharingSchema,
  shareRoleSchema,
  sharingResponseSchema,
  personSchema,
  driveMemberSchema,
  driveStorageSchema,
  storageBackendSchema,
} from "../drive.ts";

const driveFolder = S.Struct({
  id: S.String,
  name: S.String,
  kind: S.Literals(["personal", "shared", "folder"]),
  role: folderSchema.fields.role,
  parentId: S.NullOr(S.String),
  slug: S.String,
  shared: S.Boolean,
});
const driveVersion = S.Struct({
  number: S.Finite,
  createdAt: S.String,
  label: S.String,
  entryPath: S.String,
  fileCount: S.Finite,
  byteSize: S.Finite,
  createdBy: S.NullOr(S.String),
});
const driveArtifact = S.Struct({
  id: S.String,
  description: S.String,
  url: S.String,
  folderId: S.String,
  slug: S.String,
  title: S.String,
  updatedAt: S.String,
  versionCount: S.Finite,
  role: S.NullOr(S.Literals(["owner", "editor", "viewer"])),
  shared: S.Boolean,
  archived: S.Boolean,
  thumbnailUrl: S.NullOr(S.String),
  current: S.NullOr(driveVersion),
});
const drivePreview = S.Union([
  S.Struct({
    kind: S.Literals(["text", "markdown", "table"]),
    text: S.String,
    delimiter: S.optional(S.String),
    truncated: S.Boolean,
  }),
  S.Struct({
    kind: S.Literal("workbook"),
    sheets: array(S.Struct({ name: S.String, rows: array(array(S.String)) })),
    truncated: S.Boolean,
  }),
  S.Struct({ kind: S.Literal("video"), url: S.String, expiresAt: S.optional(S.String) }),
  S.Struct({ kind: S.Literal("image"), url: S.String, expiresAt: S.optional(S.String) }),
  S.Struct({ kind: S.Literal("frame"), url: S.String, expiresAt: S.optional(S.String) }),
]);
const shareTarget = S.Struct({
  type: S.Literals(["artifact", "folder"]),
  id: S.String,
  folderId: S.optional(S.String),
});
const apiKey = S.Struct({
  id: S.String,
  name: S.NullOr(S.String),
  start: S.NullOr(S.String),
  createdAt: S.String,
});

export const Drive = RpcGroup.make(
  Rpc.make("otterDrive:status", {
    success: S.Struct({ connected: S.Boolean, hidden: array(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:drives", { success: array(driveFolder), error: RequestFailure }),
  Rpc.make("otterDrive:folders", { success: array(driveFolder), error: RequestFailure }),
  Rpc.make("otterDrive:setDriveHidden", {
    payload: S.Struct({ id: S.String, hidden: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:saved", {
    payload: S.Struct({
      what: S.Literals(["shared", "folders", "artifacts"]),
      folderId: S.optional(S.String),
    }),
    success: S.NullOr(
      S.Struct({ at: S.Finite, data: S.Union([array(driveFolder), array(driveArtifact)]) }),
    ),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:artifacts", {
    payload: S.Struct({ folderId: S.String, archived: S.Boolean }),
    success: driveArtifact,
    error: RequestFailure,
    stream: true,
  }),
  Rpc.make("otterDrive:shared", { success: array(driveArtifact), error: RequestFailure }),
  Rpc.make("otterDrive:search", {
    payload: S.Struct({ query: S.String }),
    success: driveArtifact,
    error: RequestFailure,
    stream: true,
  }),
  Rpc.make("otterDrive:artifact", {
    payload: S.Struct({ id: S.String, folderId: S.optional(S.String) }),
    success: driveArtifact,
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:versions", {
    payload: S.Struct({ id: S.String, folderId: S.optional(S.String) }),
    success: array(driveVersion),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:preview", {
    payload: S.Struct({
      id: S.String,
      folderId: S.optional(S.String),
      version: S.optional(S.Finite),
    }),
    success: drivePreview,
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:prefetch", {
    payload: S.Struct({ folderId: S.String }),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:stream", {
    payload: S.Struct({
      id: S.String,
      folderId: S.optional(S.String),
      version: S.optional(S.Finite),
    }),
    success: S.Struct({ url: S.String, headers: S.Record(S.String, S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:rename", {
    payload: S.Struct({ id: S.String, folderId: S.UndefinedOr(S.String), title: S.String }),
    success: driveArtifact,
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:setArchived", {
    payload: S.Struct({ id: S.String, folderId: S.UndefinedOr(S.String), archived: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:thumbnail", {
    payload: S.Struct({ id: S.String, folderId: S.optional(S.String) }),
    success: S.NullOr(S.String),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:download", {
    payload: S.Struct({
      id: S.String,
      folderId: S.UndefinedOr(S.String),
      version: S.optional(S.Finite),
    }),
    success: S.Boolean,
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:uploadVersion", {
    payload: S.Struct({ id: S.String, folderId: S.UndefinedOr(S.String) }),
    success: S.NullOr(driveArtifact),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:move", {
    payload: S.Struct({ id: S.String, folderId: S.UndefinedOr(S.String), destination: S.String }),
    success: driveArtifact,
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:deletePermanently", {
    payload: S.Struct({ id: S.String, folderId: S.UndefinedOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:createFolder", {
    payload: S.Struct({ folderId: S.String, name: S.String }),
    success: S.Struct({ id: S.String }),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:updateFolder", {
    payload: S.Struct({
      folderId: S.String,
      name: S.optional(S.String),
      parentId: S.optional(S.String),
    }),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:deleteFolder", {
    payload: S.Struct({ folderId: S.String }),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:sharing", {
    payload: shareTarget,
    success: sharingSchema,
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:sharePeople", {
    payload: S.Struct({
      type: S.Literals(["artifact", "folder"]),
      id: S.String,
      folderId: S.optional(S.String),
      emails: array(S.String),
      role: shareRoleSchema,
      notify: S.Boolean,
      message: S.optional(S.String),
    }),
    success: sharingResponseSchema,
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:setShareRole", {
    payload: S.Struct({
      entryId: S.String,
      role: S.NullOr(S.Literals(["editor", "viewer"])),
      type: S.Literals(["artifact", "folder"]),
      id: S.String,
      folderId: S.optional(S.String),
    }),
    success: S.NullOr(S.Struct({ data: sharingSchema })),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:setShareLink", {
    payload: S.Struct({
      role: S.NullOr(S.Literals(["editor", "viewer"])),
      type: S.Literals(["artifact", "folder"]),
      id: S.String,
      folderId: S.optional(S.String),
    }),
    success: S.Struct({ data: sharingSchema }),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:people", {
    payload: S.Struct({ query: S.String }),
    success: array(personSchema),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:me", { success: S.Struct({ userId: S.String }), error: RequestFailure }),
  Rpc.make("otterDrive:resolveLink", {
    payload: S.Struct({ href: S.String }),
    success: S.NullOr(S.Struct({ location: S.String, item: S.NullOr(S.String) })),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:createDrive", {
    payload: S.Struct({ name: S.String }),
    success: S.Struct({ id: S.String }),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:renameDrive", {
    payload: S.Struct({ driveId: S.String, name: S.String }),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:deleteDrive", {
    payload: S.Struct({ driveId: S.String }),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:driveMembers", {
    payload: S.Struct({ driveId: S.String }),
    success: array(driveMemberSchema),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:transferDrive", {
    payload: S.Struct({ driveId: S.String, userId: S.String }),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:storage", {
    payload: S.Struct({ driveId: S.String }),
    success: driveStorageSchema,
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:changeStorage", {
    payload: S.Union([
      S.Struct({
        driveId: S.String,
        action: S.Literal("connect"),
        input: S.Record(S.String, S.Union([S.String, S.Boolean])),
      }),
      S.Struct({ driveId: S.String, action: S.Literal("default"), backendId: S.NullOr(S.String) }),
      S.Struct({
        driveId: S.String,
        action: S.Literal("keys"),
        backendId: S.String,
        keys: S.Record(S.String, S.String),
      }),
      S.Struct({
        driveId: S.String,
        action: S.Literals(["disconnect", "verify"]),
        backendId: S.String,
      }),
    ]),
    success: S.UndefinedOr(storageBackendSchema),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:apiKeys", { success: array(apiKey), error: RequestFailure }),
  Rpc.make("otterDrive:createApiKey", {
    payload: S.Struct({ name: S.String }),
    success: S.Struct({ key: S.String }),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:revokeApiKey", {
    payload: S.Struct({ keyId: S.String }),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:saveEdit", {
    payload: S.Struct({
      id: S.String,
      folderId: S.UndefinedOr(S.String),
      edit: S.Union([
        S.Struct({ text: S.String }),
        S.Struct({ sheets: array(S.Struct({ name: S.String, rows: array(array(S.String)) })) }),
      ]),
      source: S.Struct({ version: S.Finite, count: S.Finite }),
    }),
    success: driveArtifact,
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:promoteVersion", {
    payload: S.Struct({ id: S.String, folderId: S.UndefinedOr(S.String), version: S.Finite }),
    success: driveArtifact,
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:uploadPicked", {
    payload: S.Struct({ folderId: S.String }),
    success: array(driveArtifact),
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:uploadBytes", {
    payload: S.Struct({ folderId: S.String, name: S.String, type: S.String, base64: S.String }),
    success: driveArtifact,
    error: RequestFailure,
  }),
  Rpc.make("otterDrive:publish", {
    payload: S.Struct({
      folderId: S.String,
      accountId: S.String,
      messageId: S.String,
      attachmentId: S.optional(S.String),
      title: S.String,
    }),
    success: driveArtifact,
    error: RequestFailure,
  }),
);

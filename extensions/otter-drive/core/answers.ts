import * as S from "effect/Schema";
import * as Struct from "effect/Struct";
import * as G from "effect/SchemaGetter";
import * as Effect from "effect/Effect";
import {
  acceptLinkResponseSchema,
  artifactPreviewSchema,
  artifactSchema,
  artifactVersionSchema,
  driveMemberSchema,
  folderSchema,
  paginationSchema,
  sharedItemSchema,
} from "@otter/contracts/drive";
import type { DriveArtifact, DriveFolder, DrivePreview } from "../shared/operations.ts";

// What Drive answers and what this device kept, read only as far as the app uses them. An
// installed app can be older than the server: a field it doesn't use never refuses an answer.

const data = <A extends S.Constraint>(value: A) => S.Struct({ data: value });

const day = S.String;

const version = S.Struct({
  ...artifactVersionSchema.mapFields(
    Struct.pick(["number", "label", "entryPath", "fileCount", "byteSize"]),
  ).fields,
  createdAt: day,
  createdBy: S.NullOr(S.Struct({ name: S.String })),
});
export type ArtifactVersion = typeof version.Type;
const versions = data(S.Array(version));

const document = S.Struct({
  ...artifactSchema.mapFields(
    Struct.pick([
      "id",
      "folderId",
      "organizationId",
      "slug",
      "title",
      "description",
      "versionCount",
      "url",
      "thumbnailUrl",
      "role",
      "shared",
    ]),
  ).fields,
  updatedAt: day,
  archivedAt: S.NullOr(day),
  currentVersion: S.NullOr(version),
  preview: S.optional(
    S.Struct({
      url: S.String,
      expiresAt: day,
      contentType: S.String.pipe(S.withDecodingDefault(Effect.succeed(""))),
    }),
  ),
});
export type Artifact = typeof document.Type;
const artifact = data(document);
const artifacts = S.Struct({ data: S.Array(document), pagination: paginationSchema });

const page = data(
  S.Struct({
    ...artifactPreviewSchema.mapFields(Struct.pick(["url", "contentType"])).fields,
    expiresAt: S.optional(day),
    version: version.mapFields(Struct.pick(["number", "entryPath", "byteSize"])),
  }),
);
export type ArtifactList = typeof artifacts.Type;
export type Page = (typeof page.Type)["data"];

const folders = data(S.Array(folderSchema.mapFields(Struct.omit(["ownerUserId"]))));
const shared = data(
  S.Array(
    S.Struct({
      ...sharedItemSchema.mapFields(Struct.pick(["type", "folderSlug"])).fields,
      artifact: S.optional(document),
    }),
  ),
);
const link = data(
  acceptLinkResponseSchema.fields.data.mapFields(Struct.pick(["type", "folderId", "slug"])),
);
const made = data(S.Struct({ id: S.String }));
const members = data(
  S.mutable(S.Array(S.Struct({ ...driveMemberSchema.fields, email: S.String }))),
);
const me = data(S.Struct({ userId: S.String }));

const key = S.Struct({
  id: S.String,
  name: S.optional(S.NullOr(S.String)),
  start: S.optional(S.NullOr(S.String)),
  createdAt: S.Union([S.String, S.Finite]),
});
const apiKeys = S.Union([S.mutable(S.Array(key)), S.Struct({ apiKeys: S.optional(S.Array(key)) })]);
const madeKey = S.Struct({ key: S.String });

export const failure = S.Struct({
  error: S.Union([
    S.String.pipe(
      S.decodeTo(S.Struct({ message: S.String, code: S.Undefined }), {
        decode: G.transform((message) => ({ message, code: undefined })),
        encode: G.transform((value) => value.message),
      }),
    ),
    S.Struct({ code: S.optional(S.String), message: S.optional(S.String) }),
  ]),
});

const keptFolders = S.mutable(
  S.Array(
    S.Struct({ ...folderSchema.mapFields(Struct.omit(["ownerUserId"])).fields, shared: S.Boolean }),
  ),
) satisfies S.ConstraintDecoder<DriveFolder[]>;

const role = folderSchema.fields.role;
const keptArtifacts = S.mutable(
  S.Array(
    S.Struct({
      id: S.String,
      folderId: S.String,
      role: S.NullOr(role),
      shared: S.Boolean,
      slug: S.String,
      title: S.String,
      description: S.String,
      updatedAt: day,
      archived: S.Boolean,
      url: S.String,
      thumbnailUrl: S.NullOr(S.String),
      versionCount: S.Finite,
      current: S.NullOr(S.Struct({ ...version.fields, createdBy: S.NullOr(S.String) })),
    }),
  ),
) satisfies S.ConstraintDecoder<DriveArtifact[]>;

const drawn = { url: S.String, expiresAt: S.optional(day) };
export const keptPreview = S.Union([
  S.Struct({
    kind: S.Literals(["markdown", "table", "text"]),
    text: S.String,
    delimiter: S.optional(S.String),
    truncated: S.Boolean,
  }),
  S.Struct({
    kind: S.Literal("workbook"),
    sheets: S.mutable(
      S.Array(S.Struct({ name: S.String, rows: S.mutable(S.Array(S.mutable(S.Array(S.String)))) })),
    ),
    truncated: S.Boolean,
  }),
  S.Struct({ kind: S.Literal("video"), ...drawn }),
  S.Struct({ kind: S.Literal("image"), ...drawn }),
  S.Struct({ kind: S.Literal("frame"), ...drawn }),
]) satisfies S.ConstraintDecoder<DrivePreview>;
export const readVersions = S.decodeUnknownEffect(versions);
export const readArtifact = S.decodeUnknownEffect(artifact);
export const readArtifacts = S.decodeUnknownEffect(artifacts);
export const readPage = S.decodeUnknownEffect(page);
export const readFolders = S.decodeUnknownEffect(folders);
export const readShared = S.decodeUnknownEffect(shared);
export const readLink = S.decodeUnknownEffect(link);
export const readMade = S.decodeUnknownEffect(made);
export const readMembers = S.decodeUnknownEffect(members);
export const readMe = S.decodeUnknownEffect(me);
export const readApiKeys = S.decodeUnknownEffect(apiKeys);
export const readMadeKey = S.decodeUnknownEffect(madeKey);
export const readKeptFolders = S.decodeUnknownResult(keptFolders);
export const readKeptArtifacts = S.decodeUnknownResult(keptArtifacts);

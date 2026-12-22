import { utcTimestamp, urlString, emailAddress } from "./formats.ts";
import * as Effect from "effect/Effect";
import * as G from "effect/SchemaGetter";
import * as S from "effect/Schema";

export const actorSchema = S.Struct({
  id: S.String,
  name: S.String,
  type: S.Literals(["user", "api_key"]),
});
export type Actor = typeof actorSchema.Type;

export const artifactFileSchema = S.Struct({
  path: S.String,
  contentType: S.String,
  size: S.Natural,
  sha256: S.String,
});
export type ArtifactFile = typeof artifactFileSchema.Type;

export const artifactVersionSchema = S.Struct({
  id: S.String,
  number: S.Int.check(S.isGreaterThan(0)),
  label: S.String,
  entryPath: S.String,
  createdAt: utcTimestamp,
  createdBy: S.NullOr(actorSchema),
  fileCount: S.Natural,
  byteSize: S.Natural,
  contentHash: S.String,
});
export type ArtifactVersion = typeof artifactVersionSchema.Type;

export const artifactPreviewSchema = S.Struct({
  url: urlString,
  expiresAt: utcTimestamp,
  version: artifactVersionSchema,
  contentType: S.String,
  resourceBaseUrl: urlString,
});
export const artifactPreviewResponseSchema = S.Struct({
  data: artifactPreviewSchema,
});
export type ArtifactPreviewResponse = typeof artifactPreviewResponseSchema.Type;

export const artifactSchema = S.Struct({
  id: S.String,
  folderId: S.String,
  /** Legacy CLI response field; this is the folder ID. */
  organizationId: S.optional(S.String),
  ownerUserId: S.NullOr(S.String),
  slug: S.String,
  title: S.String,
  description: S.String,
  createdAt: utcTimestamp,
  updatedAt: utcTimestamp,
  archivedAt: S.NullOr(utcTimestamp),
  currentVersion: S.NullOr(artifactVersionSchema),
  versionCount: S.Natural,
  url: S.String,
  thumbnailUrl: S.optional(S.NullOr(S.String)),
  /** Your access: through the document's folder or its own sharing. */
  role: S.optional(S.Literals(["owner", "editor", "viewer"])),
  /** Shared with people outside its drive, or through a link. */
  shared: S.optional(S.Boolean),
  /** Its current version's link on the content host, in lists that ask (`preview=true`). */
  preview: S.optional(
    S.Struct({
      url: urlString,
      expiresAt: utcTimestamp,
      contentType: S.String,
    }),
  ),
});
export type Artifact = typeof artifactSchema.Type;

export const artifactBootstrapResponseSchema = S.Struct({
  data: S.Struct({
    artifact: artifactSchema,
    versions: S.mutable(S.Array(artifactVersionSchema)),
    preview: artifactPreviewSchema,
  }),
});
export type ArtifactBootstrapResponse = typeof artifactBootstrapResponseSchema.Type;

export const paginationSchema = S.Struct({
  nextCursor: S.NullOr(S.String),
});

export const artifactListResponseSchema = S.Struct({
  data: S.mutable(S.Array(artifactSchema)),
  pagination: paginationSchema,
});
export type ArtifactListResponse = typeof artifactListResponseSchema.Type;

export const artifactResponseSchema = S.Struct({ data: artifactSchema });
export type ArtifactResponse = typeof artifactResponseSchema.Type;

export const artifactVersionsResponseSchema = S.Struct({
  data: S.mutable(S.Array(artifactVersionSchema)),
  pagination: paginationSchema,
});
export type ArtifactVersionsResponse = typeof artifactVersionsResponseSchema.Type;

export const artifactFilesResponseSchema = S.Struct({
  data: S.mutable(S.Array(artifactFileSchema)),
});
export type ArtifactFilesResponse = typeof artifactFilesResponseSchema.Type;

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const createArtifactInputSchema = S.Struct({
  slug: S.NonEmptyString.check(S.isMaxLength(80)).check(S.isPattern(slugPattern)),
  title: S.NonEmptyString.check(S.isMaxLength(200)),
  description: S.String.check(S.isMaxLength(2_000)).pipe(S.withDecodingDefault(Effect.succeed(""))),
  entryPath: S.NonEmptyString.pipe(S.withDecodingDefault(Effect.succeed("index.html"))),
  label: S.NonEmptyString.check(S.isMaxLength(300)).pipe(
    S.withDecodingDefault(Effect.succeed("Initial version")),
  ),
});
export type CreateArtifactInput = typeof createArtifactInputSchema.Type;

export const updateArtifactInputSchema = S.Struct({
  slug: S.optional(S.NonEmptyString.check(S.isMaxLength(80)).check(S.isPattern(slugPattern))),
  title: S.optional(S.NonEmptyString.check(S.isMaxLength(200))),
  description: S.optional(S.String.check(S.isMaxLength(2_000))),
}).check(
  S.makeFilter((input) => Object.keys(input).length > 0, { message: "No updates supplied" }),
);
export type UpdateArtifactInput = typeof updateArtifactInputSchema.Type;

export const moveArtifactInputSchema = S.Unknown.pipe(
  S.decode({
    decode: G.transform((value) => {
      if (value && typeof value === "object" && "organizationId" in value && !("folderId" in value))
        return { ...value, folderId: value.organizationId };
      return value;
    }),
    encode: G.passthrough(),
  }),
  S.decodeTo(S.Struct({ folderId: S.NonEmptyString })),
);
export type MoveArtifactInput = typeof moveArtifactInputSchema.Type;

export const createUploadInputSchema = S.Struct({
  label: S.NonEmptyString.check(S.isMaxLength(300)),
  entryPath: S.NonEmptyString,
  expectedCurrentVersion: S.optional(S.Natural),
  /** Carry forward unchanged files from this version when publishing edits. */
  baseVersion: S.optional(S.Int.check(S.isGreaterThan(0))),
  files: S.mutable(
    S.Array(
      S.Struct({
        ...artifactFileSchema.fields,
        path: S.NonEmptyString.check(
          S.makeFilter((value) => !value.startsWith("/") && !value.includes("..")),
        ),
      }),
    ),
  ).check(S.isMinLength(1)),
});
export type CreateUploadInput = typeof createUploadInputSchema.Type;

export const uploadSessionSchema = S.Struct({
  id: S.String,
  artifactId: S.String,
  expiresAt: utcTimestamp,
  files: S.mutable(
    S.Array(
      S.Struct({
        path: S.String,
        uploadUrl: S.String,
        multipart: S.Boolean.pipe(S.withDecodingDefault(Effect.succeed(false))),
        partSize: S.optional(S.Int.check(S.isGreaterThan(0))),
      }),
    ),
  ),
});
export type UploadSession = typeof uploadSessionSchema.Type;

export const uploadSessionResponseSchema = S.Struct({
  data: uploadSessionSchema,
});

export const uploadPartSchema = S.Struct({
  partNumber: S.Int.check(S.isGreaterThan(0)),
  etag: S.NonEmptyString,
});
export type UploadPart = typeof uploadPartSchema.Type;
export const multipartUploadPartResponseSchema = S.Struct({ data: uploadPartSchema });
export const completeMultipartInputSchema = S.Struct({
  parts: S.mutable(S.Array(uploadPartSchema)).check(S.isMinLength(1)),
});

export const completeUploadResponseSchema = S.Struct({
  data: S.Struct({
    artifact: artifactSchema,
    version: artifactVersionSchema,
  }),
});
export type CompleteUploadResponse = typeof completeUploadResponseSchema.Type;

export const apiErrorSchema = S.Struct({
  error: S.Struct({
    code: S.String,
    message: S.String,
    details: S.optional(S.Unknown),
  }),
});
export type ApiError = typeof apiErrorSchema.Type;

export const deviceCodeResponseSchema = S.Struct({
  device_code: S.String,
  user_code: S.String,
  verification_uri: S.String,
  verification_uri_complete: S.optional(S.String),
  expires_in: S.Finite,
  interval: S.optional(S.Finite),
});

export const deviceTokenResponseSchema = S.Struct({
  access_token: S.String,
  token_type: S.String,
  expires_in: S.optional(S.Finite),
  scope: S.optional(S.String),
});

export type ApiSuccess<T> = { data: T };

export const API_VERSION = "v1";
export const DEFAULT_API_URL = "https://drive.otterware.app";

export const folderSchema = S.Struct({
  id: S.String,
  name: S.String,
  slug: S.String,
  parentId: S.NullOr(S.String),
  kind: S.Literals(["personal", "shared", "folder"]),
  ownerUserId: S.String,
  role: S.Literals(["owner", "editor", "viewer"]),
  /** Shared with people outside its drive, or through a link. */
  shared: S.optional(S.Boolean),
});
export type Folder = typeof folderSchema.Type;
export const folderListResponseSchema = S.Struct({
  data: S.mutable(S.Array(folderSchema)),
});
export const createFolderInputSchema = S.Struct({
  name: S.Trim.check(S.isBetweenLength(1, 80)),
  parentId: S.optional(S.NonEmptyString),
  kind: S.Literals(["shared", "folder"]).pipe(S.withDecodingDefault(Effect.succeed("folder"))),
});
export const updateFolderInputSchema = S.Struct({
  name: S.optional(S.Trim.check(S.isBetweenLength(1, 80))),
  parentId: S.optional(S.NonEmptyString),
});
export const inviteDriveMemberInputSchema = S.Struct({
  email: emailAddress.check(S.isMaxLength(254)),
  role: S.Literals(["viewer", "editor"]),
});
export const driveMemberSchema = S.Struct({
  id: S.String,
  email: emailAddress,
  role: S.Literals(["viewer", "editor"]),
  userId: S.NullOr(S.String),
});
export type DriveMember = typeof driveMemberSchema.Type;
export const driveMembersResponseSchema = S.Struct({
  data: S.mutable(S.Array(driveMemberSchema)),
});

export const transferDriveInputSchema = S.Struct({ userId: S.NonEmptyString });

// ---------------------------------------------------------------------------
// Sharing (Google Drive's model): a folder, with everything inside it, or a
// single document is shared with people by email as a viewer or an editor,
// or with anyone who has its link. Shared drive members have access to the
// whole drive; sharing never makes someone a member.
// ---------------------------------------------------------------------------

export const shareRoleSchema = S.Literals(["viewer", "editor"]);
export type ShareRole = typeof shareRoleSchema.Type;

export const personSchema = S.Struct({
  /** Null until the person signs in to Drive with this email. */
  userId: S.NullOr(S.String),
  email: S.String,
  name: S.NullOr(S.String),
  image: S.NullOr(S.String),
});
export type Person = typeof personSchema.Type;

export const accessEntrySchema = S.Struct({
  ...personSchema.fields,
  /** The share, or the drive membership for a shared drive itself. */
  id: S.String,
  role: shareRoleSchema,
  /** The folder whose sharing grants this access; null when granted here. */
  inheritedFrom: S.NullOr(S.Struct({ id: S.String, name: S.String })),
  /** They opened the link rather than being added by name. */
  viaLink: S.Boolean,
});
export type AccessEntry = typeof accessEntrySchema.Type;

export const sharingSchema = S.Struct({
  resource: S.Struct({
    type: S.Literals(["folder", "artifact"]),
    id: S.String,
    name: S.String,
    /** A drive itself is shared by managing its members. */
    folderKind: S.NullOr(S.Literals(["personal", "shared", "folder"])),
  }),
  /** The drive it lives in. A shared drive's members all have access. */
  drive: S.Struct({
    id: S.String,
    name: S.String,
    kind: S.Literals(["personal", "shared"]),
    memberCount: S.Natural,
  }),
  owner: personSchema,
  /** Your access to it. */
  role: S.Literals(["owner", "editor", "viewer"]),
  /** You may add people, change their access and set the link. */
  canShare: S.Boolean,
  people: S.mutable(S.Array(accessEntrySchema)),
  link: S.NullOr(S.Struct({ url: S.String, role: shareRoleSchema })),
  /** A link on a folder above it that also opens it. */
  inheritedLink: S.NullOr(
    S.Struct({
      folderId: S.String,
      folderName: S.String,
      role: shareRoleSchema,
    }),
  ),
});
export type Sharing = typeof sharingSchema.Type;

export const sharingResponseSchema = S.Struct({
  data: sharingSchema,
  /** The people just added were emailed. */
  notified: S.optional(S.Boolean),
});
export type SharingResponse = typeof sharingResponseSchema.Type;

export const createSharesInputSchema = S.Struct({
  emails: S.mutable(S.Array(emailAddress.check(S.isMaxLength(254)))).check(
    S.isBetweenLength(1, 20),
  ),
  role: shareRoleSchema,
  notify: S.Boolean.pipe(S.withDecodingDefault(Effect.succeed(true))),
  message: S.optional(S.Trim.check(S.isMaxLength(1_000))),
});
export type CreateSharesInput = typeof createSharesInputSchema.Type;

export const updateShareInputSchema = S.Struct({ role: shareRoleSchema });

export const shareLinkInputSchema = S.Struct({ role: shareRoleSchema });

export const sharedItemSchema = S.Struct({
  type: S.Literals(["folder", "artifact"]),
  /** Your access to it. */
  role: S.Literals(["owner", "editor", "viewer"]),
  sharedAt: S.String,
  sharedBy: S.NullOr(personSchema),
  owner: personSchema,
  /** Where the folder sits, or the document's folder. */
  folderSlug: S.String,
  folder: S.optional(folderSchema),
  artifact: S.optional(artifactSchema),
});
export type SharedItem = typeof sharedItemSchema.Type;

export const sharedWithMeResponseSchema = S.Struct({
  data: S.mutable(S.Array(sharedItemSchema)),
});

export const acceptLinkResponseSchema = S.Struct({
  data: S.Struct({
    type: S.Literals(["folder", "artifact"]),
    folderId: S.String,
    folderSlug: S.String,
    /** The document's slug, for an artifact link. */
    slug: S.NullOr(S.String),
  }),
});
export type AcceptLinkResponse = typeof acceptLinkResponseSchema.Type;

/**
 * A link opened without signing in: anyone with it views what it shares,
 * read-only. Nothing here names the people or drive behind it.
 */
export const linkDocumentSchema = S.Struct({
  id: S.String,
  title: S.String,
  updatedAt: utcTimestamp,
  /** Its current version, the one the link shows. */
  version: S.Struct({
    number: S.Int.check(S.isGreaterThan(0)),
    entryPath: S.String,
    byteSize: S.Natural,
  }),
});
export type LinkDocument = typeof linkDocumentSchema.Type;

export const linkFolderSchema = S.Struct({ id: S.String, name: S.String });
export type LinkFolder = typeof linkFolderSchema.Type;

export const sharedLinkResponseSchema = S.Struct({
  data: S.Struct({
    type: S.Literals(["folder", "artifact"]),
    /** The shared folder's or document's name. */
    name: S.String,
    /** A folder link: the folder open in it, the shared one or one inside. */
    folder: S.NullOr(
      S.Struct({
        ...linkFolderSchema.fields,
        /** From the shared folder down to this one. */
        path: S.mutable(S.Array(linkFolderSchema)),
        folders: S.mutable(S.Array(linkFolderSchema)),
        documents: S.mutable(S.Array(linkDocumentSchema)),
      }),
    ),
    /** A document link: the document. */
    document: S.NullOr(linkDocumentSchema),
  }),
});
export type SharedLinkResponse = typeof sharedLinkResponseSchema.Type;

export const linkPreviewResponseSchema = S.Struct({
  data: S.Struct({
    document: linkDocumentSchema,
    url: urlString,
    expiresAt: utcTimestamp,
    contentType: S.String,
    resourceBaseUrl: urlString,
  }),
});
export type LinkPreviewResponse = typeof linkPreviewResponseSchema.Type;

export const peopleResponseSchema = S.Struct({ data: S.mutable(S.Array(personSchema)) });

// ---------------------------------------------------------------------------
// Storage: the buckets a drive keeps its documents in. Without one, files live
// in Otterware's own storage. Credentials go in and never come back out.
// ---------------------------------------------------------------------------

export const storageProviderSchema = S.Literals(["s3", "gcs", "azure"]);
export type StorageProvider = typeof storageProviderSchema.Type;

/** Where a bucket's files go: never credentials. */
export const storageLocationSchema = S.Union([
  S.Struct({
    provider: S.Literal("s3"),
    bucket: S.String,
    region: S.String,
    /** Absent for Amazon S3; R2, B2, MinIO and others set theirs. */
    endpoint: S.NullOr(S.String),
    pathStyle: S.Boolean,
    prefix: S.String,
  }),
  S.Struct({
    provider: S.Literal("gcs"),
    bucket: S.String,
    prefix: S.String,
  }),
  S.Struct({
    provider: S.Literal("azure"),
    account: S.String,
    container: S.String,
    endpoint: S.NullOr(S.String),
    prefix: S.String,
  }),
]);
export type StorageLocation = typeof storageLocationSchema.Type;

export const storageBackendSchema = S.Struct({
  id: S.String,
  name: S.String,
  location: storageLocationSchema,
  /** New uploads in the drive go here. */
  isDefault: S.Boolean,
  /** Files stored in it, every version counted. */
  fileCount: S.Natural,
  byteSize: S.Natural,
  createdAt: S.String,
  /** When a write, read and delete last succeeded. */
  verifiedAt: S.NullOr(S.String),
});
export type StorageBackend = typeof storageBackendSchema.Type;

export const driveStorageSchema = S.Struct({
  /** Null: new uploads go to Otterware's storage. */
  defaultBackendId: S.NullOr(S.String),
  /** Files still in Otterware's storage. */
  otterware: S.Struct({
    fileCount: S.Natural,
    byteSize: S.Natural,
  }),
  backends: S.mutable(S.Array(storageBackendSchema)),
});
export type DriveStorage = typeof driveStorageSchema.Type;
export const driveStorageResponseSchema = S.Struct({ data: driveStorageSchema });

const prefixSchema = S.optional(
  S.String.check(S.isMaxLength(200))
    .check(S.isPattern(/^[^\\]*$/, { message: "Use forward slashes in the prefix." }))
    .pipe(
      S.decodeTo(S.String, {
        decode: G.transform((value) => {
          const trimmed = value.trim().replace(/^\/+/, "");
          return trimmed && !trimmed.endsWith("/") ? `${trimmed}/` : trimmed;
        }),
        encode: G.passthrough(),
      }),
    ),
);
const endpointSchema = S.optional(
  urlString.pipe(
    S.decodeTo(S.String, {
      decode: G.transform((value) => value.replace(/\/+$/, "")),
      encode: G.passthrough(),
    }),
  ),
);
const secretSchema = S.Trim.check(S.isBetweenLength(1, 4096));

export const createStorageBackendInputSchema = S.Union([
  S.Struct({
    provider: S.Literal("s3"),
    name: S.Trim.check(S.isBetweenLength(1, 80)),
    bucket: S.Trim.check(S.isBetweenLength(1, 255)),
    region: S.Trim.check(S.isBetweenLength(1, 64)).pipe(
      S.withDecodingDefault(Effect.succeed("us-east-1")),
    ),
    endpoint: endpointSchema,
    /** Defaults to path style for a custom endpoint, virtual hosts for AWS. */
    pathStyle: S.optional(S.Boolean),
    prefix: prefixSchema,
    accessKeyId: secretSchema,
    secretAccessKey: secretSchema,
    makeDefault: S.optional(S.Boolean),
  }),
  S.Struct({
    provider: S.Literal("gcs"),
    name: S.Trim.check(S.isBetweenLength(1, 80)),
    bucket: S.Trim.check(S.isBetweenLength(1, 255)),
    prefix: prefixSchema,
    /** An HMAC key for a service account (Cloud Storage → Interoperability). */
    accessKeyId: secretSchema,
    secretAccessKey: secretSchema,
    makeDefault: S.optional(S.Boolean),
  }),
  S.Struct({
    provider: S.Literal("azure"),
    name: S.Trim.check(S.isBetweenLength(1, 80)),
    account: S.Trim.check(S.isBetweenLength(1, 64)),
    container: S.Trim.check(S.isBetweenLength(1, 63)),
    endpoint: endpointSchema,
    prefix: prefixSchema,
    accountKey: S.optional(secretSchema),
    sasToken: S.optional(secretSchema),
    makeDefault: S.optional(S.Boolean),
  }).check(
    S.makeFilter(
      (value) =>
        Boolean(value.accountKey) !== Boolean(value.sasToken) || {
          path: ["accountKey"],
          issue: "Give either an account key or a SAS token.",
        },
    ),
  ),
]);
export type CreateStorageBackendInput = typeof createStorageBackendInputSchema.Encoded;

export const updateDriveStorageInputSchema = S.Struct({
  defaultBackendId: S.NullOr(S.String),
});

export const storageBackendResponseSchema = S.Struct({
  data: storageBackendSchema,
});

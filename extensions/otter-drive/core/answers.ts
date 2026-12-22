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
import { z } from "zod";
import type { DriveArtifact, DriveFolder, DrivePreview } from "../shared/operations.ts";

// What Drive answers and what this device kept, read only as far as the app uses them. An
// installed app can be older than the server: a field it doesn't use never refuses an answer.

export const data = <A extends z.ZodType>(value: A) => z.object({ data: value });

const day = z.string();

const version = artifactVersionSchema
  .pick({ number: true, label: true, entryPath: true, fileCount: true, byteSize: true })
  .extend({ createdAt: day, createdBy: z.object({ name: z.string() }).nullable() });
export type ArtifactVersion = z.infer<typeof version>;
export const versions = data(z.array(version));

const document = artifactSchema
  .pick({
    id: true,
    folderId: true,
    organizationId: true,
    slug: true,
    title: true,
    description: true,
    versionCount: true,
    url: true,
    thumbnailUrl: true,
    role: true,
    shared: true,
  })
  .extend({
    updatedAt: day,
    archivedAt: day.nullable(),
    currentVersion: version.nullable(),
    preview: z
      .object({ url: z.string(), expiresAt: day, contentType: z.string().default("") })
      .optional(),
  });
export type Artifact = z.infer<typeof document>;
export const artifact = data(document);
export const artifacts = data(z.array(document)).extend({ pagination: paginationSchema });

export const page = data(
  artifactPreviewSchema.pick({ url: true, contentType: true }).extend({
    expiresAt: day.optional(),
    version: version.pick({ number: true, entryPath: true, byteSize: true }),
  }),
);
export type Page = z.infer<typeof page>["data"];

export const folders = data(z.array(folderSchema.omit({ ownerUserId: true })));
export const shared = data(
  z.array(
    sharedItemSchema
      .pick({ type: true, folderSlug: true })
      .extend({ artifact: document.optional() }),
  ),
);
export const link = data(
  acceptLinkResponseSchema.shape.data.pick({ type: true, folderId: true, slug: true }),
);
export const made = data(z.object({ id: z.string() }));
export const members = data(z.array(driveMemberSchema.extend({ email: z.string() })));
export const me = data(z.object({ userId: z.string() }));

const key = z.object({
  id: z.string(),
  name: z.string().nullish(),
  start: z.string().nullish(),
  createdAt: z.union([z.string(), z.number()]),
});
export const apiKeys = z.union([z.array(key), z.object({ apiKeys: z.array(key).optional() })]);
export const madeKey = z.object({ key: z.string() });

export const failure = z.object({
  error: z.union([
    z.string().transform((message) => ({ message, code: undefined })),
    z.object({ code: z.string().optional(), message: z.string().optional() }),
  ]),
});

export const keptFolders = z.array(
  folderSchema.omit({ ownerUserId: true }).extend({ shared: z.boolean() }),
) satisfies z.ZodType<DriveFolder[]>;

const role = folderSchema.shape.role;
export const keptArtifacts = z.array(
  z.object({
    id: z.string(),
    folderId: z.string(),
    role: role.nullable(),
    shared: z.boolean(),
    slug: z.string(),
    title: z.string(),
    description: z.string(),
    updatedAt: day,
    archived: z.boolean(),
    url: z.string(),
    thumbnailUrl: z.string().nullable(),
    versionCount: z.number(),
    current: version.extend({ createdBy: z.string().nullable() }).nullable(),
  }),
) satisfies z.ZodType<DriveArtifact[]>;

const drawn = { url: z.string(), expiresAt: day.optional() };
export const keptPreview = z.discriminatedUnion("kind", [
  z.object({
    kind: z.enum(["markdown", "table", "text"]),
    text: z.string(),
    delimiter: z.string().optional(),
    truncated: z.boolean(),
  }),
  z.object({
    kind: z.literal("workbook"),
    sheets: z.array(z.object({ name: z.string(), rows: z.array(z.array(z.string())) })),
    truncated: z.boolean(),
  }),
  z.object({ kind: z.literal("video"), ...drawn }),
  z.object({ kind: z.literal("image"), ...drawn }),
  z.object({ kind: z.literal("frame"), ...drawn }),
]) satisfies z.ZodType<DrivePreview>;

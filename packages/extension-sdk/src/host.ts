import { z } from "zod";
import {
  MAX_RELEASE_CHARS,
  compareVersions,
  releaseSchema,
  type ExtensionRelease,
} from "./catalog.ts";
import {
  EXTENSION_API_VERSION,
  contributionId,
  digest,
  label,
  packageId,
  permissionList,
  resolveContributions,
  type ExtensionManifest,
  type ExtensionPermission,
} from "./manifest.ts";

export { packageId };
export { RESERVED_PUBLISHERS } from "./manifest.ts";

// Other schema errors can contain arbitrary input from the file.
export function extensionApiError(error: unknown) {
  if (!(error instanceof z.ZodError)) return;
  return error.issues.find(
    (issue) => issue.code === "invalid_value" && issue.path.at(-1) === "apiVersion",
  )?.message;
}

export const CATALOG_LIMITS = {
  installations: 32,
  connections: 20,
  records: 500,
  matches: 25,
  name: 80,
  title: 300,
  query: 120,
} as const;

export function validGrants(release: ExtensionRelease, grants: ExtensionPermission[]) {
  return (
    (!grants.length || grants.includes("storage.local")) &&
    grants.every((permission) => release.otter.permissions.includes(permission))
  );
}

const uuid = z.uuid();
const connection = z.strictObject({
  id: uuid,
  name: label(CATALOG_LIMITS.name),
  count: z.number().int().nonnegative().max(CATALOG_LIMITS.records),
});
export const installedExtension = z.strictObject({
  release: releaseSchema,
  enabled: z.boolean(),
  grants: permissionList,
  connections: z
    .array(connection)
    .max(CATALOG_LIMITS.connections)
    .refine((items) => new Set(items.map(({ id }) => id)).size === items.length),
  previous: releaseSchema.nullable(),
});

export const catalogSource = z.enum(["directory", "private", "developer"]);
export const storedInstallation = installedExtension
  .extend({
    source: catalogSource,
    activation: uuid,
  })
  .refine(
    ({ release, previous, grants }) =>
      validGrants(release, grants) && (!previous || previous.otter.id === release.otter.id),
  );
export type CatalogSource = z.infer<typeof catalogSource>;
export type CatalogConnection = z.infer<typeof connection>;
export type CatalogRecord = { id: string; title: string; completed: boolean; createdAt: number };
export type CatalogMatch = { connectionId: string; record: CatalogRecord };
export type InstalledExtension = z.infer<typeof installedExtension>;

export type CatalogEntry = {
  id: string;
  source: CatalogSource;
  latest: ExtensionRelease | null;
  installed: InstalledExtension | null;
  activation?: string;
  blocked?: string;
};

export type CatalogSnapshot = {
  owner: string;
  revision: number;
  developerMode: boolean;
  entries: CatalogEntry[];
  unavailable?: { id: string; count: number }[];
  warning?: string;
};

const json = z.string().min(1).max(MAX_RELEASE_CHARS);
const install = { sha256: digest, grants: permissionList };
const change = z.discriminatedUnion("op", [
  z.strictObject({ op: z.enum(["install", "update", "rollback"]), id: packageId, ...install }),
  z.strictObject({ op: z.literal("import"), json, ...install }),
  z.strictObject({ op: z.literal("enable"), id: packageId, enabled: z.boolean() }),
  z.strictObject({ op: z.literal("grants"), id: packageId, grants: permissionList }),
  z.strictObject({ op: z.literal("connect"), id: packageId, name: label(CATALOG_LIMITS.name) }),
  z.strictObject({ op: z.literal("disconnect"), id: packageId, connectionId: uuid }),
  z.strictObject({
    op: z.literal("uninstall"),
    id: z.union([packageId, z.string().regex(/^unreadable-\d{1,2}$/)]),
  }),
]);

const selection = z.strictObject({
  accountId: z.string().min(1).max(512),
  messageId: z.string().min(1).max(2048),
  subject: z.string().min(1).max(2048),
});
const destination = { id: packageId, connectionId: uuid, contributionId };
const surface = z.enum(["command", "module"]);

export const listItems = z.strictObject({
  connectionId: uuid,
  query: z.string().max(CATALOG_LIMITS.query).optional(),
});
export const createItem = z.strictObject({
  connectionId: uuid,
  title: label(CATALOG_LIMITS.title),
});

const invocation = z.union([
  listItems.extend({ ...destination, action: z.literal("list"), surface }),
  createItem.extend({ ...destination, action: z.literal("create"), surface }),
  z.strictObject({
    ...destination,
    surface: z.literal("module"),
    action: z.literal("complete"),
    recordId: uuid,
    completed: z.boolean(),
  }),
  z.strictObject({
    ...destination,
    surface: z.literal("message"),
    action: z.literal("create"),
    selection,
    confirmed: z.literal(true),
  }),
]);

const owner = z.string().min(1).max(128);
const current = { owner, revision: z.number().int().nonnegative() };
export const catalogRequest = {
  list: z.strictObject({ owner }),
  inspect: z.strictObject({ owner, json }),
  search: z.strictObject({
    ...current,
    id: packageId,
    contributionId,
    query: z.string().max(CATALOG_LIMITS.query).trim().min(1),
  }),
  change: z.strictObject({ ...current, change }),
  invoke: z.strictObject({ ...current, invocation }),
};

export type CatalogChange = z.infer<typeof change>;
export type CatalogSelection = z.infer<typeof selection>;
export type CatalogInvocation = z.infer<typeof invocation>;
export type CatalogResult = { revision: number; records: CatalogRecord[] };
export type CatalogSearch = z.infer<typeof catalogRequest.search>;
export type CatalogRequest = { owner: string; revision: number };

export interface CatalogOperations {
  list(params: { owner: string }): CatalogSnapshot;
  search(params: CatalogSearch): CatalogMatch[];
  inspect(params: { owner: string; json: string }): ExtensionRelease;
  change(params: CatalogRequest & { change: CatalogChange }): CatalogSnapshot;
  invoke(params: CatalogRequest & { invocation: CatalogInvocation }): CatalogResult;
}

export type ActiveExtension = {
  activation: string;
  version: string;
  manifest: ExtensionManifest;
  connections: CatalogConnection[];
  grants: ExtensionPermission[];
};

// Item counts and unrelated installs change the revision, not the available commands or tools.
export function registrationKey(owner: string, extension: ActiveExtension) {
  return JSON.stringify([
    owner,
    extension.manifest.id,
    extension.activation,
    extension.connections.map(({ id, name }) => [id, name]),
  ]);
}

export function canUpdate({ latest, installed }: CatalogEntry): boolean {
  return (
    latest?.otter.apiVersion === EXTENSION_API_VERSION &&
    installed?.release.otter.apiVersion === EXTENSION_API_VERSION &&
    compareVersions(latest.version, installed.release.version) > 0
  );
}

export function activeExtensions(snapshot: CatalogSnapshot): ActiveExtension[] {
  return snapshot.entries.flatMap(({ installed, activation, blocked }) => {
    if (!activation || !installed?.enabled || blocked) return [];
    const { release, grants, connections } = installed;
    const contributes = resolveContributions(release.otter, grants);
    if (!contributes) return [];
    return [
      {
        activation,
        version: release.version,
        manifest: { ...release.otter, contributes },
        connections,
        grants,
      },
    ];
  });
}

import * as SchemaIssue from "effect/SchemaIssue";
import * as G from "effect/SchemaGetter";
import * as S from "effect/Schema";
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

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();
// Other schema errors can contain arbitrary input from the file.
export function extensionApiError(error: unknown) {
  if (!S.isSchemaError(error)) return;
  return formatIssues(error.issue).issues.find(
    (issue) =>
      issue.path?.at(-1) === "apiVersion" &&
      issue.message.startsWith("Expected Otter extension API "),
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

const uuid = S.String.check(
  S.isUUID(),
  S.makeFilter((value) => !value.includes("F") || !/^[-f]+$/i.test(value)),
);
const connection = S.Struct({
  id: uuid,
  name: label(CATALOG_LIMITS.name),
  count: S.mutableKey(S.Natural.check(S.isLessThanOrEqualTo(CATALOG_LIMITS.records))),
});
export const installedExtension = S.Struct({
  release: S.mutableKey(releaseSchema),
  enabled: S.mutableKey(S.Boolean),
  grants: S.mutableKey(permissionList),
  connections: S.mutable(S.Array(connection))
    .check(S.isMaxLength(CATALOG_LIMITS.connections))
    .check(S.makeFilter((items) => new Set(items.map(({ id }) => id)).size === items.length)),
  previous: S.mutableKey(S.NullOr(releaseSchema)),
});

export const catalogSource = S.Literals(["directory", "private", "developer"]);
export const storedInstallation = S.Struct({
  ...installedExtension.fields,
  source: catalogSource,
  activation: S.mutableKey(uuid),
}).check(
  S.makeFilter(
    ({ release, previous, grants }) =>
      validGrants(release, grants) && (!previous || previous.otter.id === release.otter.id),
  ),
);
export type CatalogSource = typeof catalogSource.Type;
export type CatalogConnection = typeof connection.Type;
export type CatalogRecord = { id: string; title: string; completed: boolean; createdAt: number };
export type CatalogMatch = { connectionId: string; record: CatalogRecord };
export type InstalledExtension = typeof installedExtension.Type;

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

const json = S.String.check(S.isMinLength(1)).check(S.isMaxLength(MAX_RELEASE_CHARS));
const install = { sha256: digest, grants: permissionList };
const change = S.Union([
  S.Struct({ op: S.Literals(["install", "update", "rollback"]), id: packageId, ...install }),
  S.Struct({ op: S.Literal("import"), json, ...install }),
  S.Struct({ op: S.Literal("enable"), id: packageId, enabled: S.Boolean }),
  S.Struct({ op: S.Literal("grants"), id: packageId, grants: permissionList }),
  S.Struct({ op: S.Literal("connect"), id: packageId, name: label(CATALOG_LIMITS.name) }),
  S.Struct({ op: S.Literal("disconnect"), id: packageId, connectionId: uuid }),
  S.Struct({
    op: S.Literal("uninstall"),
    id: S.Union([packageId, S.String.check(S.isPattern(/^unreadable-\d{1,2}$/))]),
  }),
]);

const selection = S.Struct({
  accountId: S.String.check(S.isMinLength(1)).check(S.isMaxLength(512)),
  messageId: S.String.check(S.isMinLength(1)).check(S.isMaxLength(2048)),
  subject: S.String.check(S.isMinLength(1)).check(S.isMaxLength(2048)),
});
const destination = { id: packageId, connectionId: uuid, contributionId };
const surface = S.Literals(["command", "module"]);

export const listItems = S.Struct({
  connectionId: uuid,
  query: S.optional(S.String.check(S.isMaxLength(CATALOG_LIMITS.query))),
});
export const createItem = S.Struct({
  connectionId: uuid,
  title: label(CATALOG_LIMITS.title),
});

const invocation = S.Union([
  S.Struct({ ...listItems.fields, ...destination, action: S.Literal("list"), surface }),
  S.Struct({ ...createItem.fields, ...destination, action: S.Literal("create"), surface }),
  S.Struct({
    ...destination,
    surface: S.Literal("module"),
    action: S.Literal("complete"),
    recordId: uuid,
    completed: S.Boolean,
  }),
  S.Struct({
    ...destination,
    surface: S.Literal("message"),
    action: S.Literal("create"),
    selection,
    confirmed: S.Literal(true),
  }),
]);

const owner = S.String.check(S.isMinLength(1)).check(S.isMaxLength(128));
const current = { owner, revision: S.Natural };
export const catalogRequest = {
  list: S.Struct({ owner }),
  inspect: S.Struct({ owner, json }),
  search: S.Struct({
    ...current,
    id: packageId,
    contributionId,
    query: S.String.check(S.isMaxLength(CATALOG_LIMITS.query)).pipe(
      S.decodeTo(S.NonEmptyString, {
        decode: G.transform((value) => value.trim()),
        encode: G.passthrough(),
      }),
    ),
  }),
  change: S.Struct({ ...current, change }),
  invoke: S.Struct({ ...current, invocation }),
};

export type CatalogChange = typeof change.Type;
export type CatalogSelection = typeof selection.Type;
export type CatalogInvocation = typeof invocation.Type;
export type CatalogResult = { revision: number; records: CatalogRecord[] };
export type CatalogSearch = typeof catalogRequest.search.Type;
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

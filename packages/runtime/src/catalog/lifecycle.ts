import { compareVersions, type ExtensionPermission, type ExtensionRelease } from "@otterware/sdk";
import {
  CATALOG_LIMITS,
  canUpdate,
  validGrants,
  type CatalogChange,
  type CatalogEntry,
} from "@otterware/sdk/host";
import { UserError } from "../logger.ts";
import { changed, type CatalogState, type Installation, type Removal } from "./store.ts";
import type { Directory } from "./directory.ts";

function validateGrants(release: ExtensionRelease, grants: ExtensionPermission[]) {
  if (!validGrants(release, grants))
    throw new UserError("Review the permissions for this version.");
}

type ReleaseChange = Extract<CatalogChange, { sha256: string }>;

function switchRelease(
  state: CatalogState,
  entry: CatalogEntry,
  current: Installation | undefined,
  release: ExtensionRelease | null,
  change: ReleaseChange,
) {
  if (!release || release.sha256 !== change.sha256) throw changed();
  validateGrants(release, change.grants);
  if (current) replaceRelease(entry, current, release, change);
  else install(state, entry, release, change);
}

function replaceRelease(
  entry: CatalogEntry,
  current: Installation,
  release: ExtensionRelease,
  change: ReleaseChange,
) {
  if (change.op === "install") throw changed();
  if (change.op === "import") validateImport(current, release);
  if (change.op === "update" && !canUpdate(entry)) throw changed();
  current.activation = crypto.randomUUID();
  // Keep the last digest even if that version is temporarily missing from a private feed.
  // The directory verifies it again before showing it as a rollback target.
  current.previous = current.release;
  current.release = release;
  current.grants = change.grants;
}

function validateImport(
  { source, release: installed, previous }: Installation,
  release: ExtensionRelease,
) {
  const isNewer = compareVersions(release.version, installed.version) > 0;
  const rewritesPrevious =
    previous?.version === release.version && previous.sha256 !== release.sha256;
  if (source !== "developer" || !isNewer || rewritesPrevious)
    throw new UserError("Choose a newer development version with a unique digest.");
}

function install(
  state: CatalogState,
  { source }: CatalogEntry,
  release: ExtensionRelease,
  { op, grants }: ReleaseChange,
) {
  if (op !== "install" && op !== "import") throw changed();
  if (state.installs.length + state.unavailable.size >= CATALOG_LIMITS.installations)
    throw new UserError("Remove an extension before installing another.");
  state.installs.push({
    source,
    activation: crypto.randomUUID(),
    release,
    grants,
    enabled: true,
    connections: [],
    previous: null,
  });
}

function disconnect({ connections, release }: Installation, connectionId: string): Removal {
  const at = connections.findIndex((item) => item.id === connectionId);
  if (at < 0) throw changed();
  connections.splice(at, 1);
  return { id: release.otter.id, connectionId };
}

function setGrants(current: Installation, grants: ExtensionPermission[]) {
  validateGrants(current.release, grants);
  const isSame =
    grants.length === current.grants.length &&
    grants.every((permission) => current.grants.includes(permission));
  if (!isSame) current.activation = crypto.randomUUID();
  current.grants = grants;
}

function connect({ enabled, grants, connections }: Installation, name: string) {
  if (!enabled || !grants.includes("storage.local"))
    throw new UserError("Enable local storage for this extension first.");
  if (connections.length >= CATALOG_LIMITS.connections)
    throw new UserError(`This extension already has ${CATALOG_LIMITS.connections} connections.`);
  if (connections.some((connection) => connection.name.toLowerCase() === name.toLowerCase()))
    throw new UserError("Choose another connection name.");
  connections.push({ id: crypto.randomUUID(), name, count: 0 });
}

function changeInstalled(
  state: CatalogState,
  current: Installation,
  change: Exclude<CatalogChange, ReleaseChange>,
  blocked: string | undefined,
): Removal | undefined {
  switch (change.op) {
    case "uninstall":
      state.installs.splice(state.installs.indexOf(current), 1);
      return { id: change.id };
    case "disconnect":
      return disconnect(current, change.connectionId);
  }
  if (blocked) throw new UserError(blocked);
  switch (change.op) {
    case "enable":
      if (change.enabled !== current.enabled) current.activation = crypto.randomUUID();
      current.enabled = change.enabled;
      return;
    case "grants":
      setGrants(current, change.grants);
      return;
    case "connect":
      connect(current, change.name);
      return;
  }
}

/** Edits `state`, and says which items go with it. */
export function changeInstall(
  state: CatalogState,
  directory: Directory,
  change: CatalogChange,
  imported?: ExtensionRelease,
): Removal | undefined {
  const id = change.op === "import" ? imported?.otter.id : change.id;
  if (!id) throw changed();
  const unavailable = state.unavailable.get(id);
  if (unavailable) {
    if (change.op !== "uninstall")
      throw new UserError("Remove the unavailable installation before installing this extension.");
    state.unavailable.delete(id);
    return { id: unavailable.key };
  }
  const current = state.installs.find((install) => install.release.otter.id === id);
  const entry =
    directory.snapshot(state).entries.find((item) => item.id === id) ??
    (imported && { id, source: "developer" as const, latest: null, installed: null });
  if (!entry) throw changed();
  if ("sha256" in change) {
    const release =
      change.op === "rollback" ? (entry.installed?.previous ?? null) : (imported ?? entry.latest);
    switchRelease(state, entry, current, release, change);
    return;
  }
  if (!current) throw changed();
  return changeInstalled(state, current, change, entry.blocked);
}

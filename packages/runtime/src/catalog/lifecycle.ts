import { compareVersions, type ExtensionPermission, type ExtensionRelease } from "@otterware/sdk";
import {
  CATALOG_LIMITS,
  canUpdate,
  validGrants,
  type CatalogChange,
  type CatalogEntry,
} from "@otterware/sdk/host";
import { UserError } from "../logger.ts";
import { changed, removeItems, type CatalogState, type Installation } from "./store.ts";
import type { Directory } from "./directory.ts";

function validateGrants(release: ExtensionRelease, grants: ExtensionPermission[]) {
  if (!validGrants(release, grants))
    throw new UserError("Review the permissions for this version.");
}

function switchRelease(
  state: CatalogState,
  entry: CatalogEntry,
  current: Installation | undefined,
  release: ExtensionRelease | null,
  change: Extract<CatalogChange, { sha256: string }>,
) {
  if (!release || release.sha256 !== change.sha256) throw changed();
  validateGrants(release, change.grants);
  if (current) {
    if (change.op === "install") throw changed();
    if (change.op === "import") {
      if (
        current.source !== "developer" ||
        compareVersions(release.version, current.release.version) <= 0 ||
        (current.previous?.version === release.version &&
          current.previous.sha256 !== release.sha256)
      )
        throw new UserError("Choose a newer development version with a unique digest.");
    }
    if (change.op === "update" && !canUpdate(entry)) throw changed();
    current.activation = crypto.randomUUID();
    // Keep the last digest even if that version is temporarily missing from a private feed.
    // The directory verifies it again before showing it as a rollback target.
    current.previous = current.release;
    current.release = release;
    current.grants = change.grants;
  } else {
    if (change.op !== "install" && change.op !== "import") throw changed();
    if (state.installs.length + state.unavailable.size >= CATALOG_LIMITS.installations)
      throw new UserError("Remove an extension before installing another.");
    state.installs.push({
      source: entry.source,
      activation: crypto.randomUUID(),
      release,
      grants: change.grants,
      enabled: true,
      connections: [],
      previous: null,
    });
  }
}

export function changeInstall(
  state: CatalogState,
  directory: Directory,
  change: CatalogChange,
  imported?: ExtensionRelease,
) {
  const id = change.op === "import" ? imported?.otter.id : change.id;
  if (!id) throw changed();
  const unavailable = state.unavailable.get(id);
  if (unavailable) {
    if (change.op !== "uninstall")
      throw new UserError("Remove the unavailable installation before installing this extension.");
    removeItems(state.owner, unavailable.key);
    state.unavailable.delete(id);
    return;
  }
  const index = state.installs.findIndex((install) => install.release.otter.id === id);
  const current = state.installs[index];
  const entry =
    directory.snapshot(state).entries.find((item) => item.id === id) ??
    (imported && { id, source: "developer" as const, latest: null, installed: null });
  if (!entry) throw changed();
  if ("sha256" in change) {
    const release =
      change.op === "rollback" ? (entry.installed?.previous ?? null) : (imported ?? entry.latest);
    return switchRelease(state, entry, current, release, change);
  }

  if (!current) throw changed();
  if (change.op === "uninstall") {
    removeItems(state.owner, id);
    state.installs.splice(index, 1);
    return;
  }
  if (change.op === "disconnect") {
    const at = current.connections.findIndex((item) => item.id === change.connectionId);
    if (at < 0) throw changed();
    removeItems(state.owner, id, change.connectionId);
    current.connections.splice(at, 1);
    return;
  }
  if (entry.blocked) throw new UserError(entry.blocked);
  if (change.op === "enable" && change.enabled !== current.enabled) {
    current.activation = crypto.randomUUID();
    current.enabled = change.enabled;
  }
  if (change.op === "grants") {
    validateGrants(current.release, change.grants);
    if (
      change.grants.length !== current.grants.length ||
      change.grants.some((permission) => !current.grants.includes(permission))
    )
      current.activation = crypto.randomUUID();
    current.grants = change.grants;
  }
  if (change.op === "connect") {
    if (!current.enabled || !current.grants.includes("storage.local"))
      throw new UserError("Enable local storage for this extension first.");
    if (current.connections.length >= CATALOG_LIMITS.connections)
      throw new UserError(`This extension already has ${CATALOG_LIMITS.connections} connections.`);
    if (current.connections.some(({ name }) => name.toLowerCase() === change.name.toLowerCase()))
      throw new UserError("Choose another connection name.");
    current.connections.push({ id: crypto.randomUUID(), name: change.name, count: 0 });
  }
}

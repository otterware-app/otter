import { fromSpace, isSpaceId } from "@otter/client/places";

const KEY = "gmail:last-location";
type Location = { accountId: string; labelId: string };
type Profile = { owner: string; ids: ReadonlySet<string> };

function read(): (Location & { owner?: string }) | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (typeof saved?.accountId === "string" && typeof saved.labelId === "string") return saved;
  } catch {
    // The app can start without a saved location.
  }
  return null;
}

function installed(location: Location) {
  return isSpaceId(location.accountId) && location.accountId.startsWith("__ext-");
}

export function initialLocation() {
  const saved = read();
  return saved && installed(saved) ? "installed" : saved;
}

export function loadLastLocation(profile?: Profile): Location | null {
  const saved = read();
  if (!saved || !installed(saved)) return saved;
  if (!profile || saved.owner !== profile.owner || !profile.ids.has(fromSpace(saved.accountId)))
    return null;
  return { accountId: saved.accountId, labelId: saved.labelId };
}

export function saveLastLocation(location: Location, profile?: Profile) {
  const scoped = installed(location);
  if (scoped && !profile?.ids.has(fromSpace(location.accountId))) return;
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({ ...location, owner: scoped ? profile?.owner : undefined }),
    );
  } catch {
    // Storage can be unavailable.
  }
}

export function forgetLastWorkspace(owner: string, ids?: ReadonlySet<string>) {
  const saved = read();
  if (!saved || !installed(saved) || saved.owner !== owner || ids?.has(fromSpace(saved.accountId)))
    return;
  try {
    localStorage.removeItem(KEY);
  } catch {
    // An old copy's location cannot be restored by a different account.
  }
}

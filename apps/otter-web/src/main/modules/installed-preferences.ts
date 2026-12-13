import { listen } from "@otter/client/bridge";
import { setModuleVisible as setBundledVisible } from "@otter/client/modules";
import type { CatalogSnapshot } from "@otterware/sdk/host";
import { catalogContributions } from "../extensions/catalog/contributions";
import { forgetLastWorkspace } from "../home/last-location";

const key = (owner: string) => "otter:installed-modules:" + owner;
const listeners = new Set<() => void>();
type Choices = { hidden: string[]; order: string[] };
type Profile = Choices & { owner: string; ids: Set<string> };
let profile: Profile | undefined;
let retained: string | undefined;

const installedMode = "workspace:ext-";
export const bundledOrder = (order: string[]) =>
  order.filter((mode) => !mode.startsWith(installedMode));

function read(owner: string) {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key(owner)) ?? "null");
    if (!stored || typeof stored !== "object") return;
    const { hidden, order } = stored as Partial<Choices>;
    if (!Array.isArray(hidden) || !Array.isArray(order)) return;
    if ([...hidden, ...order].every((item) => typeof item === "string")) return { hidden, order };
  } catch {
    // Local storage can be unavailable.
  }
}

function publish(next?: Profile) {
  if (next === profile) return;
  profile = next;
  for (const listener of listeners) listener();
}

function save(next: Profile) {
  const { owner, hidden, order } = next;
  try {
    if (hidden.length || order.length)
      localStorage.setItem(key(owner), JSON.stringify({ hidden, order }));
    else localStorage.removeItem(key(owner));
  } catch {
    // Keep unsaved choices for this window's session.
  }
  publish(next);
}

function restore(owner: string, ids: Set<string>, saved = read(owner)) {
  const hidden = saved?.hidden.filter((id) => ids.has(id)) ?? [];
  const order =
    saved?.order.filter(
      (mode) => !mode.startsWith(installedMode) || ids.has(mode.slice("workspace:".length)),
    ) ?? [];
  const next = {
    owner,
    ids,
    hidden,
    order: order.some((mode) => mode.startsWith(installedMode)) ? order : [],
  };
  if (saved && (saved.hidden.length !== hidden.length || saved.order.length !== next.order.length))
    save(next);
  else publish(next);
}

function retain(owner?: string) {
  if (retained && retained !== owner) {
    forgetLastWorkspace(retained);
    try {
      localStorage.removeItem(key(retained));
    } catch {
      // The discarded copy's identifier cannot be reused.
    }
  }
  retained = owner;
}

// Use the full inventory so pausing or losing access preserves a module's place.
export function syncInstalledPreferences(snapshot?: CatalogSnapshot) {
  if (!snapshot) return publish();
  const ids = new Set<string>();
  for (const { installed } of snapshot.entries) {
    if (!installed) continue;
    const { declarations } = catalogContributions(installed.release.otter, false);
    for (const module of declarations.modules ?? []) ids.add(module.id);
  }
  const { owner } = snapshot;
  retain(owner);
  if (profile?.owner === owner) {
    const previous = profile;
    if (previous.ids.size === ids.size && [...ids].every((id) => previous.ids.has(id))) return;
    forgetLastWorkspace(owner, ids);
    return restore(owner, ids, previous);
  }
  restore(owner, ids);
}

export const installedPreferences = () => profile;

function onStorage(event: StorageEvent) {
  if (!profile || (event.key !== key(profile.owner) && event.key !== null)) return;
  const stored = read(profile.owner);
  // Other windows can hear about a new installation before their catalog catches up.
  publish({ ...profile, hidden: stored?.hidden ?? [], order: stored?.order ?? [] });
}

let offAccount: (() => void) | undefined;
export function subscribeInstalledPreferences(listener: () => void) {
  if (!listeners.size) {
    window.addEventListener("storage", onStorage);
    offAccount = listen("otter:state", ({ user, accountDataId }) => {
      if (user || accountDataId) return;
      retain();
      publish();
    });
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      offAccount?.();
      offAccount = undefined;
      window.removeEventListener("storage", onStorage);
    }
  };
}

export function setModuleVisible(id: string, visible: boolean) {
  if (!id.startsWith("ext-")) return setBundledVisible(id, visible);
  if (!profile?.ids.has(id)) return;
  const hidden = new Set(profile.hidden);
  if (visible) hidden.delete(id);
  else hidden.add(id);
  save({ ...profile, hidden: [...hidden] });
}

export function setInstalledOrder(order: string[]) {
  if (!profile || !order.some((mode) => mode.startsWith(installedMode))) return;
  save({ ...profile, order });
}

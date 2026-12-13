import { useMemo, useSyncExternalStore } from "react";
import { loadList, saveList } from "./local-lists";
import {
  bundledOrder,
  installedPreferences,
  setInstalledOrder,
  subscribeInstalledPreferences,
} from "./installed-preferences";
import { useVisibleAppModules } from "./registry";
import type { AppModule } from "./types";

const KEY = "otter:mode-order";
let saved: string[] | undefined;
const listeners = new Set<() => void>();

function read() {
  return (saved ??= bundledOrder(loadList(KEY)));
}

function publish(order: string[]) {
  saved = order;
  for (const listener of listeners) listener();
}

function onStorage(event: StorageEvent) {
  if (event.key === KEY || event.key === null) publish(bundledOrder(loadList(KEY)));
}

function subscribe(listener: () => void) {
  if (!listeners.size) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      window.removeEventListener("storage", onStorage);
      saved = undefined;
    }
  };
}

export function useRailModules() {
  const modules = useVisibleAppModules();
  const savedOrder = useSyncExternalStore(subscribe, read);
  const local = useSyncExternalStore(subscribeInstalledPreferences, installedPreferences);
  const order = local?.order.length ? local.order : savedOrder;
  return useMemo(() => {
    const rank = ({ mode }: AppModule) => {
      const index = order.indexOf(mode);
      return index < 0 ? order.length : index;
    };
    return modules.toSorted((a, b) => rank(a) - rank(b));
  }, [modules, order]);
}

export function moveRailModule(
  modules: readonly AppModule[],
  id: string,
  target: string,
  after: boolean,
) {
  const visible: string[] = modules.map(({ mode }) => mode);
  if (id === target || !visible.includes(id) || !visible.includes(target)) return;
  const moved = visible.filter((mode) => mode !== id);
  moved.splice(moved.indexOf(target) + Number(after), 0, id);

  // Replace the visible slots in place so a hidden module keeps its position.
  const local = installedPreferences();
  const prior = local?.order.length ? local.order : read();
  const order = [...new Set([...prior, ...visible])];
  let index = 0;
  const next = order.map((mode) => (visible.includes(mode) ? moved[index++] : mode));
  const shared = bundledOrder(next);
  saveList(KEY, shared);
  setInstalledOrder(next);
  publish(shared);
}

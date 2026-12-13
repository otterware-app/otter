import { useLayoutEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  activeExtensions,
  registrationKey,
  type CatalogRequest,
  type CatalogSnapshot,
} from "@otterware/sdk/host";
import { useCatalog } from "@otter/client/catalog";
import { syncInstalledPreferences } from "../../modules/installed-preferences";
import { replaceCatalogExtensions } from "../registry";
import { ActionDialog, type Prompt } from "./actions";
import { CatalogContext } from "./state";
import { catalogSurfaces } from "./surfaces";
import type { UiExtension } from "../types";

type OpenPrompt = Prompt & { key: number };

export function catalogHost(client: QueryClient, waitForRoute: boolean) {
  let session: CatalogRequest | undefined;
  let release: (() => void) | undefined;
  let registrations = new Map<string, UiExtension>();
  let nextPrompt = 0;
  let searches: string[] = [];
  let view: { ready: boolean; prompt: OpenPrompt | null } = { ready: !waitForRoute, prompt: null };
  const listeners = new Set<() => void>();
  function publish(prompt: OpenPrompt | null, ready = view.ready) {
    if (view.ready === ready && view.prompt === prompt) return;
    view = { ready, prompt };
    for (const listener of listeners) listener();
  }
  function forgetResults() {
    for (const id of searches) client.removeQueries({ queryKey: ["palette-search", id] });
    searches = [];
  }
  function clearRegistrations() {
    session = undefined;
    registrations.clear();
    release?.();
    release = undefined;
    forgetResults();
    publish(null);
  }
  function stop() {
    syncInstalledPreferences();
    clearRegistrations();
  }
  function sync(snapshot?: CatalogSnapshot) {
    syncInstalledPreferences(snapshot);
    const active = snapshot && activeExtensions(snapshot);
    if (!active?.length || !snapshot) {
      clearRegistrations();
      publish(null, true);
      return;
    }
    const { owner, revision } = snapshot;
    const updated = session?.revision !== revision || session.owner !== owner;
    session = { owner, revision };
    const next = new Map<string, UiExtension>();
    for (const extension of active) {
      const key = registrationKey(owner, extension);
      const current = () => (registrations.get(key) === ui ? session : undefined);
      const ui: UiExtension =
        registrations.get(key) ??
        catalogSurfaces(extension, current, (prompt) => publish({ ...prompt, key: ++nextPrompt }));
      next.set(key, ui);
    }
    const prior = [...registrations.values()];
    const surfaces = [...next.values()];
    const replaced = prior.length !== surfaces.length || surfaces.some((ui, i) => ui !== prior[i]);
    if (replaced || updated) forgetResults();
    registrations = next;
    if (replaced) release = replaceCatalogExtensions(surfaces);
    searches = surfaces.filter((ui) => ui.paletteSearch).map((ui) => ui.manifest.id);
    const { prompt } = view;
    const retained =
      prompt && surfaces.some((ui) => ui.manifest.id === prompt.id && prior.includes(ui));
    if (!retained || (updated && prompt.action === "list")) publish(null, true);
    else if (updated) publish({ ...prompt, session }, true);
  }
  return {
    sync,
    stop,
    close(key: number) {
      if (view.prompt?.key === key) publish(null);
    },
    view: () => view,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function CatalogHost({
  waitForRoute,
  children,
}: {
  waitForRoute: boolean;
  children: ReactNode;
}) {
  const state = useCatalog();
  const client = useQueryClient();
  const host = useMemo(() => catalogHost(client, waitForRoute), [client, waitForRoute]);
  const { ready, prompt } = useSyncExternalStore(host.subscribe, host.view);
  useLayoutEffect(() => host.stop, [host]);
  useLayoutEffect(() => {
    if (!state.loading) host.sync(state.snapshot);
    else host.stop();
  }, [host, state.loading, state.snapshot]);
  return (
    <CatalogContext.Provider value={state}>
      {ready ? children : null}
      {prompt && prompt.session.owner === state.owner ? (
        <ActionDialog key={prompt.key} prompt={prompt} close={() => host.close(prompt.key)} />
      ) : null}
    </CatalogContext.Provider>
  );
}

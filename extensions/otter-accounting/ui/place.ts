import { useSyncExternalStore } from "react";
import { NO_FILTERS, currentWorkspace, placeOf, type Filters } from "../shared/filters";
import { useAccountingStatus, useOverview, useWorkspaces } from "../shared/hooks";

let selection = { workspace: "", filters: NO_FILTERS };
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const filtersFor = (workspace?: string) =>
  selection.workspace === workspace ? selection.filters : NO_FILTERS;
export function setFilters(workspace: string, patch: Partial<Filters>) {
  selection = { workspace, filters: { ...filtersFor(workspace), ...patch } };
  for (const listener of listeners) listener();
}
export const resetFilters = () => setFilters("", NO_FILTERS);

export function useFilters(workspace?: string) {
  return useSyncExternalStore(subscribe, () => filtersFor(workspace));
}

export function usePlace(location: string) {
  const status = useAccountingStatus();
  const connected = status.data?.connected === true;
  const workspaces = useWorkspaces(connected);
  const place = placeOf(location);
  const list = connected ? (workspaces.data ?? []) : [];
  const workspace = currentWorkspace(list, place);
  const overview = useOverview(workspace?.id);
  const account = overview.data?.accounts.find((a) => a.id === place.account) ?? null;
  return {
    signedOut: status.data !== undefined && !connected,
    workspaces: list,
    workspace,
    overview: workspace ? overview.data : undefined,
    account,
    forecast: place.forecast,
    loading:
      status.isPending ||
      (connected && (workspaces.isPending || (workspace && overview.isPending))),
    error:
      (workspaces.data ? null : workspaces.error) ??
      (overview.data ? null : overview.error) ??
      null,
  };
}

import { useNavigate } from "@tanstack/react-router";
import { placeHref, workspaceSpace } from "@otter/client/places";
import { useCallback } from "react";
import { extensionState } from "./registry";
import type { WorkspaceLocation } from "./types";
import type { AppModule, Workspace } from "../modules/types";

export function moduleOfSpace(spaceId: string): AppModule | undefined {
  return extensionState().enabledModules.find((module) => module.space === spaceId);
}

export function workspaceOf(spaceId: string): Workspace | undefined {
  return moduleOfSpace(spaceId)?.workspace;
}

// Routes remain reserved while their module is off. Otherwise an old workspace
// URL looks like a legacy mailbox and triggers a message lookup.
export function isWorkspaceSegment(segment: string): boolean {
  return (
    /^ext-[a-z0-9-]+$/.test(segment) ||
    extensionState().catalog.modules.some(({ workspace, id }) => workspace && id === segment)
  );
}

export function useOpenWorkspace(): (
  id: string,
  to?: Partial<WorkspaceLocation>,
  replace?: boolean,
) => void {
  const navigate = useNavigate();
  return useCallback(
    (id, to = {}, replace = false) => {
      const space = workspaceSpace(id);
      const workspace = workspaceOf(space);
      if (!workspace) return;
      const href = placeHref(space, to.location ?? workspace.home, to.item);
      void navigate({ href, replace });
    },
    [navigate],
  );
}

import { useNavigate } from "@tanstack/react-router";
import type { Artifact } from "@otter/contracts/drive";
import { toast } from "@/ui/toast";
import type { DriveSearch } from "./drive/documents";
import type { Folder } from "./folders";
import type { DriveLayout } from "./use-drive-layout";
import type { useDriveSelection } from "./use-drive-selection";

export function useDriveNavigation(
  {
    selectFolder,
    folder,
    sharedView,
    parentFolder,
    inSharedFolder,
  }: ReturnType<typeof useDriveSelection>,
  view: DriveSearch["view"],
  { closeDrawer }: DriveLayout,
) {
  const navigate = useNavigate();

  const goHome = (update: Partial<DriveSearch> = {}) =>
    void navigate({
      to: "/home",
      search: (current) => ({
        folder: current.folder,
        q: current.q,
        sort: current.sort,
        view: current.view,
        kind: current.kind,
        ...update,
      }),
    });

  const openFolder = (next: Folder) => {
    closeDrawer();
    void selectFolder(next.id).catch((reason: unknown) =>
      toast.error("Could not open the folder", {
        description: reason instanceof Error ? reason.message : String(reason),
      }),
    );
    goHome({ folder: next.id, view: undefined, kind: undefined, q: undefined });
  };

  const openShared = () => {
    closeDrawer();
    goHome({ folder: undefined, view: "shared", kind: undefined, q: undefined });
  };

  const openSettings = (pane: string) => navigate({ to: "/settings/$pane", params: { pane } });

  const openDriveSettings = (drive: Folder) =>
    void selectFolder(drive.id).then(() => openSettings("drive"));

  const openUploaded = (uploaded: Artifact) => {
    if (folder)
      void navigate({
        to: "/$folderSlug/a/$slug",
        params: { folderSlug: folder.slug, slug: uploaded.slug },
      });
  };

  const wayUp = () => {
    if (parentFolder) return () => openFolder(parentFolder);
    return inSharedFolder ? openShared : null;
  };
  const listsWholeFolder = !sharedView && folder !== null && (view ?? "all") === "all";

  return {
    goHome,
    openFolder,
    openShared,
    openSettings,
    openDriveSettings,
    openUploaded,
    goUp: listsWholeFolder ? wayUp() : null,
  };
}

import { useEffect, useState } from "react";
import { useIsNarrow, useStoredBoolean, useStoredWidth } from "./panes";
import type { Place } from "./use-drive-selection";

export function useDriveLayout(place: Place) {
  const narrow = useIsNarrow();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [expanded, setExpanded] = useStoredBoolean("otterdrive:viewer-expanded", false);
  const listWidth = useStoredWidth("otterdrive:list-width", 360, 280, 560);
  const settingsOpen = place.kind === "settings";
  const documentOpen = place.kind === "document";
  const viewerExpanded = documentOpen && expanded && !narrow;
  const showList = !settingsOpen && !viewerExpanded && (!narrow || !documentOpen);
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- Leaving the phone layout closes its drawer.
    if (!narrow) setDrawerOpen(false);
  }, [narrow]);

  const toggleSidebar = () => {
    if (settingsOpen && narrow) setDrawerOpen((open) => !open);
    else if (documentOpen && !narrow) setExpanded((current) => !current);
    else return false;
  };

  return {
    narrow,
    settingsOpen,
    documentOpen,
    viewerExpanded,
    showSidebar: settingsOpen && !narrow,
    showList,
    showMain: !narrow || documentOpen || settingsOpen,
    settingsInDrawer: settingsOpen && narrow,
    drawerOpen: narrow && drawerOpen,
    closeDrawer: () => setDrawerOpen(false),
    showListBesideViewer: () => setExpanded(false),
    toggleExpanded: () => setExpanded((current) => !current),
    toggleSidebar,
    listWidth,
  };
}

export type DriveLayout = ReturnType<typeof useDriveLayout>;

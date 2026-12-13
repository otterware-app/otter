/** Ported from T3 Code (github.com/pingdotgg/t3code at a107f8a07, apps/web/src/components/settings/ThemeEditorPanel.tsx; MIT, see THIRD_PARTY_NOTICES.md). */
import type { ThemeColorRole, ThemeColors } from "@otter/shared/themes";
import { useEffect, useState } from "react";
import { highlightedRoles } from "./theme-editor-roles";
import {
  clearThemeInspectorHighlights,
  highlightThemeRoleUsage,
  refreshThemeInspectorSpotlight,
} from "./theme-inspector";

export function useThemeRoleUsage(
  selectedRole: ThemeColorRole | null,
  advanced: boolean,
  colors: ThemeColors,
) {
  const [usageCount, setUsageCount] = useState<number | null>(null);
  const rolesKey = selectedRole ? highlightedRoles(selectedRole, advanced, colors).join(",") : "";

  useEffect(() => {
    clearThemeInspectorHighlights();
    if (selectedRole === null) {
      // oxlint-disable-next-line react/set-state-in-effect -- Reset the last count when the spotlight closes.
      setUsageCount(null);
      return;
    }
    const roles = rolesKey.split(",") as ThemeColorRole[];
    const refreshHighlights = () => setUsageCount(highlightThemeRoleUsage(roles));
    refreshHighlights();
    // A refresh snapshots computed styles for the whole tree twice, so it is
    // throttled rather than run per frame: a streaming reply or a virtualized
    // list mutates the DOM continuously and would otherwise stall the main
    // thread for as long as the inspector is open.
    const MIN_REFRESH_INTERVAL_MS = 500;
    let refreshFrame: number | null = null;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    let lastRefreshAt = performance.now();
    const scheduleRefresh = () => {
      if (refreshFrame !== null || refreshTimer !== null) return;
      const wait = Math.max(0, MIN_REFRESH_INTERVAL_MS - (performance.now() - lastRefreshAt));
      const run = () => {
        refreshFrame = null;
        refreshTimer = null;
        lastRefreshAt = performance.now();
        refreshHighlights();
      };
      if (wait === 0) refreshFrame = requestAnimationFrame(run);
      else refreshTimer = setTimeout(run, wait);
    };
    const observer = new MutationObserver((mutations) => {
      if (
        mutations.every(
          (mutation) =>
            mutation.target instanceof Element &&
            (mutation.target.closest("#theme-inspector-spotlight") ||
              mutation.target.closest("[data-theme-editor-panel]")),
        )
      ) {
        return;
      }
      scheduleRefresh();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    let spotlightFrame: number | null = null;
    const scheduleSpotlightRefresh = () => {
      spotlightFrame ??= requestAnimationFrame(() => {
        spotlightFrame = null;
        refreshThemeInspectorSpotlight();
      });
    };
    window.addEventListener("resize", scheduleSpotlightRefresh);
    window.addEventListener("scroll", scheduleSpotlightRefresh, true);
    return () => {
      observer.disconnect();
      if (refreshFrame !== null) cancelAnimationFrame(refreshFrame);
      if (refreshTimer !== null) clearTimeout(refreshTimer);
      if (spotlightFrame !== null) cancelAnimationFrame(spotlightFrame);
      window.removeEventListener("resize", scheduleSpotlightRefresh);
      window.removeEventListener("scroll", scheduleSpotlightRefresh, true);
      clearThemeInspectorHighlights();
    };
  }, [rolesKey, selectedRole]);

  return usageCount;
}

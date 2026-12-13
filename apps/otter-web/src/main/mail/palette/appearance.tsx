import { useEffect, useState } from "react";
import { MonitorIcon, MoonIcon, PaletteIcon, SunIcon } from "lucide-react";
import { getThemeModes } from "../../theme/theme-palette";
import {
  previewTheme,
  setColorScheme,
  setThemeForAppearance,
  useAppThemes,
  useThemeChoice,
} from "../../theme/apply-theme";
import type { ThemeSource } from "@otter/contracts";
import type { Page, PaletteGroup, PaletteItem } from "./groups";

const ICON = "size-4";

export function useAppearance(page: Page): PaletteGroup[] | null {
  const themeChoice = useThemeChoice();
  const themes = useAppThemes();
  const [scheme, setScheme] = useState<ThemeSource>("system");
  useEffect(() => {
    let active = true;
    void window.desktopBridge.nativeTheme
      .getInfo()
      .then((info) => {
        if (active) setScheme(info.themeSource);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  if (page === "appearance") {
    const options = [
      { id: "system", title: "System", icon: <MonitorIcon className={ICON} /> },
      { id: "light", title: "Light", icon: <SunIcon className={ICON} /> },
      { id: "dark", title: "Dark", icon: <MoonIcon className={ICON} /> },
    ] as const;
    return [
      {
        id: "appearance",
        label: "Change appearance",
        items: options.map((o) => ({
          id: `appearance:${o.id}`,
          icon: o.icon,
          title: o.title,
          checked: scheme === o.id,
          run: () => void setColorScheme(o.id),
        })),
      },
    ];
  }

  if (page === "theme") {
    return [
      {
        id: "theme",
        label: "Change theme",
        items: themes.map((t) => ({
          id: `theme:${t.id}`,
          icon: <PaletteIcon className={ICON} />,
          title: t.label,
          checked: getThemeModes(t).every((mode) => themeChoice[mode] === t.id),
          run: () => {
            for (const mode of getThemeModes(t)) setThemeForAppearance(mode, t.id);
          },
        })),
      },
    ];
  }

  return null;
}

export function useThemePreview(page: Page, item: PaletteItem | undefined) {
  const previewId = page === "theme" ? item?.id.replace(/^theme:/, "") : undefined;
  useEffect(() => {
    if (!previewId) return;
    previewTheme(previewId);
    return () => previewTheme(null);
  }, [previewId]);
}

import { SettingsGroup } from "@otter/ui/components/settings";

import { FontSizeRow, ReadingWidthRow, useColorScheme } from "../settings/appearance-controls";
import { SchemeCard, ThemeCard } from "../settings/theme/theme-cards";
import {
  setThemeForAppearance,
  themeColors,
  useAppThemes,
  useThemeChoice,
} from "../theme/apply-theme";
import { StepHeader } from "./step-controls";

export function LookStep() {
  const choice = useThemeChoice();
  const themes = useAppThemes();
  const [scheme, setScheme] = useColorScheme();
  const light = themeColors(choice.light, "light");
  const dark = themeColors(choice.dark, "dark");
  return (
    <>
      <StepHeader
        title="Make it yours"
        description="Everything changes as you click. Pick a theme for both, or just its light or dark half, then the text size and how wide mail reads."
      />
      <div className="grid grid-cols-3 gap-3">
        {(["system", "light", "dark"] as const).map((s) => (
          <SchemeCard
            key={s}
            scheme={s}
            selected={scheme === s}
            light={light}
            dark={dark}
            onSelect={() => void setScheme(s)}
          />
        ))}
      </div>
      <div className="mt-6 grid grid-cols-4 gap-3">
        {themes.map((theme) => (
          <ThemeCard
            key={theme.id}
            theme={theme}
            pickedModes={(["light", "dark"] as const).filter((m) => choice[m] === theme.id)}
            onPick={(modes) => {
              for (const mode of modes) setThemeForAppearance(mode, theme.id);
            }}
          />
        ))}
      </div>
      <SettingsGroup className="mt-6">
        <FontSizeRow />
        <ReadingWidthRow />
      </SettingsGroup>
    </>
  );
}

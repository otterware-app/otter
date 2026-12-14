import { SettingsGroup } from "@otter/ui/components/settings";

import { FontSizeRow, ReadingWidthRow, useColorScheme } from "../settings/appearance-controls";
import { SchemePicker, ThemeCard } from "../settings/theme/theme-cards";
import { setThemeChoice, useAppThemes, useSelectedTheme } from "../theme/apply-theme";
import { StepHeader } from "./step-controls";

export function LookStep() {
  const selectedTheme = useSelectedTheme();
  const themes = useAppThemes();
  const [scheme, setScheme] = useColorScheme();
  return (
    <>
      <StepHeader
        title="Make it yours"
        description="Choose a theme, then adjust the text size and reading width."
      />
      <SchemePicker theme={selectedTheme} scheme={scheme} onSelect={setScheme} />
      <div className="mt-6 grid grid-cols-4 gap-3">
        {themes.map((theme) => (
          <ThemeCard
            key={theme.id}
            theme={theme}
            selected={selectedTheme.id === theme.id}
            onPick={() => setThemeChoice(theme.id)}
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

import {
  SettingsPageContainer,
  SettingsResetButton,
  SettingsRow,
  SettingsSection,
} from "@otter/ui/components/settings";
import { features } from "../features";
import {
  DEFAULT_PANEL_ANIMATION_DURATION_MS,
  MAX_PANEL_ANIMATION_DURATION_MS,
  MIN_PANEL_ANIMATION_DURATION_MS,
  setPanelAnimationDurationMs,
  usePanelAnimationDurationMs,
} from "../panel-animations";
import { themeColors, useThemeChoice, useThemeDesign } from "../theme/apply-theme";
import {
  CONTRAST,
  GLASS_OPACITY,
  setInterfaceSetting,
  useInterfaceSetting,
  type InterfaceSetting,
} from "../theme/interface-settings";
import { FontSizeRow, ReadingWidthRow, SettingSlider, useColorScheme } from "./appearance-controls";
import { useEnabledAppModules } from "../modules/registry";
import { PanelAnimationsPreview } from "./panel-animations-preview";
import { searchableSetting } from "./settings-catalog";
import { SchemeCard } from "./theme/theme-cards";
import { ThemeLibrary } from "./theme/theme-library";

function PercentSettingRow({
  setting,
  searchId,
  label,
  description,
}: {
  setting: InterfaceSetting;
  searchId: "contrast" | "glass-opacity";
  label: string;
  description: string;
}) {
  const value = useInterfaceSetting(setting);
  return (
    <SettingsRow
      {...searchableSetting(searchId)}
      description={description}
      control={
        <div className="w-full sm:w-52">
          <SettingSlider
            id={`${searchId}-slider`}
            label={label}
            value={value}
            valueLabel={`${value}%`}
            min={setting.min}
            max={setting.max}
            step={setting.step}
            onChange={(next) => setInterfaceSetting(setting, next)}
          />
        </div>
      }
      resetAction={
        value !== setting.defaultValue ? (
          <SettingsResetButton
            label={label.toLowerCase()}
            onClick={() => setInterfaceSetting(setting, setting.defaultValue)}
          />
        ) : null
      }
    />
  );
}

export function AppearancePane() {
  const modules = useEnabledAppModules();
  const choice = useThemeChoice();
  const design = useThemeDesign();
  const [scheme, setScheme] = useColorScheme();

  const panelAnimationDurationMs = usePanelAnimationDurationMs();

  const light = themeColors(choice.light, "light");
  const dark = themeColors(choice.dark, "dark");

  return (
    <SettingsPageContainer title="Appearance">
      {/* The scheme and the themes it wears, together (T3 Code's). */}
      <div className="space-y-6">
        <SettingsSection
          {...searchableSetting("color-scheme")}
          variant="plain"
          headerAction={
            scheme !== "system" ? (
              <SettingsResetButton label="color scheme" onClick={() => void setScheme("system")} />
            ) : null
          }
        >
          <div className="grid grid-cols-3 gap-2">
            {(["system", "light", "dark"] as const).map((s) => (
              <SchemeCard
                key={s}
                compact
                scheme={s}
                selected={scheme === s}
                light={light}
                dark={dark}
                onSelect={() => void setScheme(s)}
              />
            ))}
          </div>
        </SettingsSection>

        <ThemeLibrary />
      </div>

      <SettingsSection title="Interface">
        <PercentSettingRow
          setting={CONTRAST}
          searchId="contrast"
          label="Contrast"
          description="Adjust the contrast of text and borders across the app."
        />
        {/* Margin's overlays and frame are always solid. */}
        {design !== "margin" ? (
          <PercentSettingRow
            setting={GLASS_OPACITY}
            searchId="glass-opacity"
            label="Glass opacity"
            description={
              features.windowGlass
                ? "Higher values make menus, popovers, dialogs and the window's glass more solid."
                : "Higher values make menus, popovers and dialogs more solid."
            }
          />
        ) : null}
        <FontSizeRow id={searchableSetting("font-size").id} />
        <ReadingWidthRow id={searchableSetting("reading-width").id} />
      </SettingsSection>

      <SettingsSection title="Motion">
        <SettingsRow
          {...searchableSetting("panel-animations")}
          description="Set how fast panels open and close."
          control={
            <div className="grid w-full grid-cols-[5rem_minmax(0,1fr)] items-center gap-3 sm:w-auto sm:grid-cols-[7rem_13rem] sm:gap-4">
              <PanelAnimationsPreview durationMs={panelAnimationDurationMs} />
              <SettingSlider
                id="panel-animation-duration"
                label="Panel animation duration"
                value={panelAnimationDurationMs}
                valueLabel={`${panelAnimationDurationMs} ms`}
                min={MIN_PANEL_ANIMATION_DURATION_MS}
                max={MAX_PANEL_ANIMATION_DURATION_MS}
                step={25}
                onChange={setPanelAnimationDurationMs}
              />
            </div>
          }
          resetAction={
            panelAnimationDurationMs !== DEFAULT_PANEL_ANIMATION_DURATION_MS ? (
              <SettingsResetButton
                label="panel animations"
                onClick={() => setPanelAnimationDurationMs(DEFAULT_PANEL_ANIMATION_DURATION_MS)}
              />
            ) : null
          }
        />
      </SettingsSection>

      {modules.map(({ id, shell }) => (shell?.Appearance ? <shell.Appearance key={id} /> : null))}
    </SettingsPageContainer>
  );
}

import {
  SettingsGroup,
  SettingsPageContainer,
  SettingsResetButton,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
} from "@otter/ui/components/settings";
import { Switch } from "@otter/ui/components/switch";
import { Toggle, ToggleGroup } from "@otter/ui/components/toggle-group";
import { features } from "../features";
import {
  DEFAULT_PANEL_ANIMATION_DURATION_MS,
  MAX_PANEL_ANIMATION_DURATION_MS,
  MIN_PANEL_ANIMATION_DURATION_MS,
  setPanelAnimationDurationMs,
  usePanelAnimationDurationMs,
} from "../panel-animations";
import { useSelectedTheme, useThemeDesign } from "../theme/apply-theme";
import {
  CONTRAST,
  DEFAULT_ROOT_LAYOUT,
  GLASS_OPACITY,
  SHOW_WORKSPACE_NAME,
  SHOW_MODULE_INDICATORS,
  setInterfaceToggle,
  setNavigationStyle,
  useInterfaceToggle,
  useNavigationStyle,
  setInterfaceSetting,
  setRootLayout,
  useInterfaceSetting,
  useRootLayout,
  type InterfaceSetting,
} from "../theme/interface-settings";
import { FontSizeRow, ReadingWidthRow, SettingSlider, useColorScheme } from "./appearance-controls";
import { useEnabledAppModules } from "../modules/registry";
import { PanelAnimationsPreview } from "./panel-animations-preview";
import { searchableSetting } from "./settings-catalog";
import { singleAppearanceOf } from "../theme/theme-palette";
import { SchemePicker } from "./theme/theme-cards";
import { ThemeLibrary } from "./theme/theme-library";

function RootLayoutRow() {
  const layout = useRootLayout();
  return (
    <SettingsRow
      {...searchableSetting("root-layout")}
      description="Choose how panes fit inside the window."
      control={
        <ToggleGroup aria-label="Root layout" value={[layout]} className="grid w-full grid-cols-2">
          {(["inset", "edge"] as const).map((value) => (
            <Toggle
              key={value}
              value={value}
              onClick={() => setRootLayout(value)}
              className="h-7 gap-1.5 px-2 text-body sm:text-body"
            >
              <svg
                aria-hidden
                viewBox="0 0 20 16"
                className="hidden w-5 fill-none stroke-current @min-[30rem]/settings-row:block"
              >
                <rect x="1" y="1" width="18" height="14" rx="2.5" />
                {value === "inset" ? (
                  <rect x="6" y="4" width="11" height="9" rx="1.5" />
                ) : (
                  <path d="M6 1v14" />
                )}
              </svg>
              {value === "inset" ? "Inset" : "Edge to edge"}
            </Toggle>
          ))}
        </ToggleGroup>
      }
      resetAction={
        layout !== DEFAULT_ROOT_LAYOUT ? (
          <SettingsResetButton
            label="root layout"
            onClick={() => setRootLayout(DEFAULT_ROOT_LAYOUT)}
          />
        ) : null
      }
    />
  );
}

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

function NavigationStyleRow() {
  const style = useNavigationStyle();
  const showIndicators = useInterfaceToggle(SHOW_MODULE_INDICATORS);
  const showName = useInterfaceToggle(SHOW_WORKSPACE_NAME);
  const setting = searchableSetting("navigation-style");
  return (
    <SettingsRow
      {...setting}
      description="Switch modules from the left rail or a menu beside the sidebar toggle."
      resetAction={
        style !== "rail" ? (
          <SettingsResetButton
            label="navigation style"
            onClick={() => setNavigationStyle("rail")}
          />
        ) : null
      }
      control={
        <SettingsSelect
          ariaLabel={setting.title}
          value={style}
          options={[
            { value: "rail", label: "Module rail" },
            { value: "menu", label: "Module menu" },
          ]}
          onValueChange={(value) => {
            if (value === "rail" || value === "menu") setNavigationStyle(value);
          }}
        />
      }
    >
      <div className="my-2 border-s-2 border-border/60 ps-3">
        <SettingsRow
          className="px-0 py-1"
          {...searchableSetting("module-indicators")}
          description="Show notification dots in the module menu and rail."
          control={
            <Switch
              aria-label={searchableSetting("module-indicators").title}
              checked={showIndicators}
              onCheckedChange={(checked) => setInterfaceToggle(SHOW_MODULE_INDICATORS, checked)}
            />
          }
        />
        {style === "menu" ? (
          <SettingsRow
            className="px-0 py-1"
            title="Show workspace name"
            description="Show the current workspace beside the menu icon in the title bar."
            control={
              <Switch
                aria-label="Show workspace name"
                checked={showName}
                onCheckedChange={(checked) => setInterfaceToggle(SHOW_WORKSPACE_NAME, checked)}
              />
            }
          />
        ) : null}
      </div>
    </SettingsRow>
  );
}

export function AppearancePane() {
  const modules = useEnabledAppModules();
  const theme = useSelectedTheme();
  const design = useThemeDesign();
  const [scheme, setScheme] = useColorScheme();

  const panelAnimationDurationMs = usePanelAnimationDurationMs();

  return (
    <SettingsPageContainer title="Appearance">
      <div className="space-y-6">
        <SettingsGroup>
          <SettingsRow
            {...searchableSetting("color-scheme")}
            resetAction={
              scheme !== "system" && !singleAppearanceOf(theme) ? (
                <SettingsResetButton
                  label="color scheme"
                  onClick={() => void setScheme("system")}
                />
              ) : null
            }
            control={<SchemePicker theme={theme} scheme={scheme} onSelect={setScheme} compact />}
          />
        </SettingsGroup>

        <ThemeLibrary />
      </div>

      <SettingsSection title="Interface">
        <NavigationStyleRow />
        <RootLayoutRow />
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

import { useLatest } from "@otter/client/use-latest";
import type { NativeThemeInfo, ThemeSource } from "@otter/contracts";
import { SettingsResetButton, SettingsRow, SettingsSelect } from "@otter/ui/components/settings";
import { toast } from "@otter/ui/components/toast";
import { useEffect, useState, type CSSProperties } from "react";
import { setColorScheme } from "../theme/apply-theme";
import {
  DEFAULT_READING_WIDTH,
  INTERFACE_FONT_SIZE,
  READING_WIDTHS,
  setInterfaceSetting,
  setReadingWidth,
  useInterfaceSetting,
  useReadingWidth,
  type ReadingWidth,
} from "../theme/interface-settings";

export type ColorScheme = ThemeSource;

export function SettingSlider({
  id,
  label,
  value,
  valueLabel,
  min,
  max,
  step,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  valueLabel: string;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  const ratio = (value - min) / (max - min);
  const style = {
    "--settings-slider-progress": `${ratio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - ratio}rem`,
  } as CSSProperties;
  return (
    <div className="flex w-full items-center gap-3">
      <output
        className="min-w-16 rounded-lg bg-muted px-2 py-1 text-center font-mono text-xs tabular-nums text-foreground"
        htmlFor={id}
      >
        {valueLabel}
      </output>
      <input
        aria-label={label}
        className="settings-slider min-w-0 flex-1"
        id={id}
        max={max}
        min={min}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
        step={step}
        style={style}
        type="range"
        value={value}
      />
    </div>
  );
}

const FONT_SIZE_OPTIONS = Array.from(
  { length: INTERFACE_FONT_SIZE.max - INTERFACE_FONT_SIZE.min + 1 },
  (_, i) => String(INTERFACE_FONT_SIZE.min + i),
).map((size) => ({ value: size, label: `${size} px` }));

export function FontSizeRow({ id }: { id?: string }) {
  const fontSize = useInterfaceSetting(INTERFACE_FONT_SIZE);
  return (
    <SettingsRow
      id={id}
      title="Font size"
      description="Text and controls across the app, messages included."
      control={
        <SettingsSelect
          ariaLabel="Font size"
          value={String(fontSize)}
          onValueChange={(size) => setInterfaceSetting(INTERFACE_FONT_SIZE, Number(size))}
          options={FONT_SIZE_OPTIONS}
        />
      }
      resetAction={
        fontSize !== INTERFACE_FONT_SIZE.defaultValue ? (
          <SettingsResetButton
            label="font size"
            onClick={() =>
              setInterfaceSetting(INTERFACE_FONT_SIZE, INTERFACE_FONT_SIZE.defaultValue)
            }
          />
        ) : null
      }
    />
  );
}

export function ReadingWidthRow({ id }: { id?: string }) {
  const readingWidth = useReadingWidth();
  return (
    <SettingsRow
      id={id}
      title="Reading width"
      description="How wide emails and threads can grow on large screens."
      control={
        <SettingsSelect
          ariaLabel="Reading width"
          value={readingWidth}
          onValueChange={(width) => setReadingWidth(width as ReadingWidth)}
          options={Object.entries(READING_WIDTHS).map(([value, { label }]) => ({ value, label }))}
        />
      }
      resetAction={
        readingWidth !== DEFAULT_READING_WIDTH ? (
          <SettingsResetButton
            label="reading width"
            onClick={() => setReadingWidth(DEFAULT_READING_WIDTH)}
          />
        ) : null
      }
    />
  );
}

export function useColorScheme(): [ColorScheme, (next: ColorScheme) => Promise<void>] {
  const [themeInfo, setThemeInfo] = useState<NativeThemeInfo | null>(null);

  const refreshThemeInfo = async () => {
    try {
      setThemeInfo(await window.desktopBridge.nativeTheme.getInfo());
    } catch (error) {
      toast.error(`Failed to get theme info: ${error}`);
    }
  };
  const refreshThemeInfoForEffect = useLatest(refreshThemeInfo);
  useEffect(() => {
    void refreshThemeInfoForEffect.current();
  }, [refreshThemeInfoForEffect]);

  const scheme: ColorScheme = themeInfo?.themeSource ?? "system";
  const setScheme = async (next: ColorScheme) => {
    console.log("[Settings:setColorScheme]", { scheme: next });
    try {
      await setColorScheme(next);
      await refreshThemeInfo();
    } catch (error) {
      toast.error(`Failed to set color scheme: ${error}`);
    }
  };
  return [scheme, setScheme];
}

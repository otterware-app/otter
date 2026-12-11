import { useEffect, useState } from "react";
import { DEFAULT_SETTINGS } from "@otter/contracts";
import { mailApi, type SyncSettings } from "@otter/client/mail/api";
import { Button } from "@otter/ui/components/button";
import { DraftInput } from "@otter/ui/components/input";
import { Switch } from "@otter/ui/components/switch";
import { toast } from "@otter/ui/components/toast";
import {
  SettingsResetButton,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
} from "@otter/ui/components/settings";
import {
  CALENDAR_DEFAULTS,
  setCalendarPreference,
  type CalendarPreferences,
  type MenuBarIcon,
} from "../calendar/preferences";
import { useNow } from "../calendar/time-grid";
import { formatClock } from "../menubar/clock-format";
import { searchableSetting } from "./settings-search";

type MenuBarSettings = Pick<SyncSettings, "menuBar" | "menuBarShortcut">;

const ICON_OPTIONS: { value: MenuBarIcon; label: string }[] = [
  { value: "none", label: "None" },
  { value: "outline", label: "Outline" },
  { value: "filled", label: "Filled" },
];

const HOUR_OPTIONS = [1, 3, 6, 12, 24].map((hours) => ({
  value: String(hours),
  label: hours === 1 ? "1 hour" : `${hours} hours`,
}));

const DAY_OPTIONS = Array.from({ length: 10 }, (_, days) => ({
  value: String(days),
  label: days === 0 ? "None" : days === 1 ? "The picked day" : `${days} days`,
}));

const CLOCK_PRESETS = ["EEE d MMM HH:mm", "HH:mm", "h:mm a", "EEE h:mm a", "'Week' w"];

/** Main's own settings (the item, its shortcut), read and saved as Settings → General's are. */
export function useMenuBarSettings() {
  const [settings, setSettings] = useState<MenuBarSettings | null>(null);
  useEffect(() => {
    let active = true;
    const load = () =>
      void mailApi
        .getSyncSettings()
        .then((s) => {
          if (active) setSettings({ menuBar: s.menuBar, menuBarShortcut: s.menuBarShortcut });
        })
        .catch(() => {});
    load();
    const off = window.desktopBridge.on("settings:changed", load);
    return () => {
      active = false;
      off();
    };
  }, []);
  const update = (patch: Partial<MenuBarSettings>) => {
    const before = settings;
    setSettings((s) => (s ? { ...s, ...patch } : s));
    void mailApi.setSyncSettings(patch).catch((error: unknown) => {
      setSettings(before);
      toast.error(`Could not save: ${error instanceof Error ? error.message : String(error)}`);
    });
  };
  return { settings, update };
}

function reset<K extends keyof CalendarPreferences>(
  prefs: CalendarPreferences,
  key: K,
  label: string,
) {
  return prefs[key] !== CALENDAR_DEFAULTS[key] ? (
    <SettingsResetButton
      label={label}
      onClick={() => setCalendarPreference(key, CALENDAR_DEFAULTS[key])}
    />
  ) : null;
}

/** Settings → General: Otter's item in the menu bar, whatever its modules put there. */
export function MenuBarSection() {
  const { settings, update } = useMenuBarSettings();
  return (
    <SettingsSection title="Menu bar">
      <SettingsRow
        {...searchableSetting("menu-bar")}
        resetAction={
          settings && settings.menuBar !== DEFAULT_SETTINGS.menuBar ? (
            <SettingsResetButton
              label="menu bar"
              onClick={() => update({ menuBar: DEFAULT_SETTINGS.menuBar })}
            />
          ) : null
        }
        description="Otter at the top of your screen: your next meeting, and a click for the month and what's coming up. Settings → Calendar chooses what it shows; Keybindings, a shortcut to open it from any app."
        control={
          <Switch
            checked={settings?.menuBar ?? false}
            disabled={!settings}
            onCheckedChange={(checked) => update({ menuBar: checked })}
            aria-label="Show Otter in the menu bar"
          />
        }
      />
    </SettingsSection>
  );
}

/** Settings → Calendar: what the calendar shows in the menu bar, while it's on in General. */
export function CalendarMenuBarSection({ prefs }: { prefs: CalendarPreferences }) {
  const now = useNow();
  const clock = prefs.menuBarClock;
  return (
    <SettingsSection title="Menu bar">
      <SettingsRow
        {...searchableSetting("menu-bar-next-meeting")}
        resetAction={reset(prefs, "menuBarNextMeeting", "next meeting")}
        description="Your next meeting and how long until it starts, or how long is left of it."
        control={
          <Switch
            checked={prefs.menuBarNextMeeting}
            onCheckedChange={(checked) => setCalendarPreference("menuBarNextMeeting", checked)}
            aria-label="Next meeting"
          />
        }
      />
      {prefs.menuBarNextMeeting ? (
        <SettingsRow
          {...searchableSetting("menu-bar-meeting-hours")}
          resetAction={reset(prefs, "menuBarMeetingHours", "next meeting hours")}
          description="Otherwise the menu bar keeps its room: the meeting shows once it's this near, and while it's on."
          control={
            <SettingsSelect
              value={String(prefs.menuBarMeetingHours)}
              onValueChange={(v) => setCalendarPreference("menuBarMeetingHours", Number(v))}
              options={HOUR_OPTIONS}
              ariaLabel="Show when the next meeting is within"
            />
          }
        />
      ) : null}
      <SettingsRow
        {...searchableSetting("menu-bar-icon")}
        resetAction={reset(prefs, "menuBarIcon", "date icon")}
        description="Today's date in a square, outlined or filled. With none, the item shows only while there's something to say."
        control={
          <SettingsSelect
            value={prefs.menuBarIcon}
            onValueChange={(v) => setCalendarPreference("menuBarIcon", v as MenuBarIcon)}
            options={ICON_OPTIONS}
            ariaLabel="Menu bar icon"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("menu-bar-month")}
        resetAction={reset(prefs, "menuBarMonth", "show month in icon")}
        control={
          <Switch
            checked={prefs.menuBarMonth}
            disabled={prefs.menuBarIcon === "none"}
            onCheckedChange={(checked) => setCalendarPreference("menuBarMonth", checked)}
            aria-label="Show month in icon"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("menu-bar-weekday")}
        resetAction={reset(prefs, "menuBarWeekday", "show weekday in icon")}
        control={
          <Switch
            checked={prefs.menuBarWeekday}
            disabled={prefs.menuBarIcon === "none"}
            onCheckedChange={(checked) => setCalendarPreference("menuBarWeekday", checked)}
            aria-label="Show weekday in icon"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("menu-bar-clock")}
        resetAction={reset(prefs, "menuBarClock", "text beside the icon")}
        description={
          <>
            {clock ? (
              <>
                Shows <span className="text-foreground">{formatClock(clock, now)}</span>.{" "}
              </>
            ) : null}
            EEE weekday, d day, MMM month, y year, HH or h hour, mm minutes, ss seconds, a AM or PM,
            w week, &apos;text&apos; as written.
          </>
        }
        control={
          <DraftInput
            value={clock}
            size="sm"
            font="mono"
            placeholder="None"
            aria-label="Text beside the icon"
            onCommit={(value) => setCalendarPreference("menuBarClock", value)}
            className="w-44"
          />
        }
      >
        <div className="flex flex-wrap gap-1.5 pb-2 pt-1">
          {CLOCK_PRESETS.map((preset) => (
            <Button
              key={preset}
              size="xs"
              variant={preset === clock ? "secondary" : "outline"}
              aria-pressed={preset === clock}
              onClick={() => setCalendarPreference("menuBarClock", preset)}
            >
              {formatClock(preset, now)}
            </Button>
          ))}
        </div>
      </SettingsRow>
      <SettingsRow
        {...searchableSetting("menu-bar-meeting-dot")}
        resetAction={reset(prefs, "menuBarMeetingDot", "meeting dot")}
        description="A dot on the icon from 10 minutes before a meeting until it ends."
        control={
          <Switch
            checked={prefs.menuBarMeetingDot}
            disabled={prefs.menuBarIcon === "none"}
            onCheckedChange={(checked) => setCalendarPreference("menuBarMeetingDot", checked)}
            aria-label="Meeting dot"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("menu-bar-agenda-days")}
        resetAction={reset(prefs, "menuBarAgendaDays", "days in agenda")}
        description="The events under the month, from the day you pick."
        control={
          <SettingsSelect
            value={String(prefs.menuBarAgendaDays)}
            onValueChange={(v) => setCalendarPreference("menuBarAgendaDays", Number(v))}
            options={DAY_OPTIONS}
            ariaLabel="Days in agenda"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("menu-bar-chime")}
        resetAction={reset(prefs, "menuBarChime", "hourly chime")}
        description="A soft sound at the start of every hour."
        control={
          <Switch
            checked={prefs.menuBarChime}
            onCheckedChange={(checked) => setCalendarPreference("menuBarChime", checked)}
            aria-label="Hourly chime"
          />
        }
      />
    </SettingsSection>
  );
}

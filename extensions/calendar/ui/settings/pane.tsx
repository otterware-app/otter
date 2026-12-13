import { listen } from "@otter/client/bridge";
import { useEffect, useState } from "react";
import { Switch } from "@otter/ui/components/switch";
import { useCalendarLists } from "../api";
import { calendarAccounts } from "../calendars";
import { MEETING_NAMES } from "@otter/contracts";
import { MeetingMark } from "../meeting";
import { getAccountDisplayName } from "@otter/client/account-style";
import { settingsApi } from "@otter/client/settings";
import type { SyncSettings } from "@otter/contracts/settings";
import { useConnectionAccounts } from "@otter/client/connections";
import { toast } from "@otter/ui/components/toast";
import {
  CALENDAR_DEFAULTS,
  setCalendarPreference,
  useCalendarPreferences,
  type CalendarPreferences,
  type TimeFormat,
  type WeekStart,
} from "../preferences";
import { features } from "@otter/otter-web/extension-kit/features";
import {
  searchableSetting,
  type SettingsSearchItemId,
} from "@otter/otter-web/extension-kit/settings/settings-catalog";
import {
  SettingsSelect,
  SettingsResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "@otter/ui/components/settings";

const WEEK_START_OPTIONS: { value: WeekStart; label: string }[] = [
  { value: "auto", label: "As in your region" },
  { value: "sunday", label: "Sunday" },
  { value: "monday", label: "Monday" },
  { value: "saturday", label: "Saturday" },
];

const TIME_FORMAT_OPTIONS: { value: TimeFormat; label: string }[] = [
  { value: "auto", label: "As in your region" },
  { value: "12", label: "12-hour (1:00 PM)" },
  { value: "24", label: "24-hour (13:00)" },
];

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

function ConferencingSection({
  meetingsByDefault,
  off,
}: {
  meetingsByDefault: string[];
  off: string[];
}) {
  const accounts = calendarAccounts(useConnectionAccounts().data ?? [], off);
  const lists = useCalendarLists(accounts.map((a) => a.id));
  const rows = accounts.flatMap((account) => {
    const calendars = lists.data?.find((l) => l.accountId === account.id)?.calendars;
    const service = calendars?.find((c) => c.primary)?.meetings;
    return service ? [{ account, service }] : [];
  });
  if (!rows.length) return null;
  return (
    <SettingsSection
      {...searchableSetting("calendar-meetings")}
      description="Add an online meeting to new events from each mailbox. Each event can still add or remove one."
    >
      {rows.map(({ account, service }) => (
        <SettingsRow
          key={account.id}
          title={
            <span className="flex items-center gap-2">
              <MeetingMark provider={service} className="size-4" />
              {MEETING_NAMES[service]}
            </span>
          }
          description={`New events from ${getAccountDisplayName(account)} (${account.email})`}
          control={
            <Switch
              checked={meetingsByDefault.includes(account.id)}
              onCheckedChange={(checked) =>
                setCalendarPreference(
                  "meetingsByDefault",
                  checked
                    ? [...meetingsByDefault, account.id]
                    : meetingsByDefault.filter((id) => id !== account.id),
                )
              }
              aria-label={`Add ${MEETING_NAMES[service]} to new events from ${account.email}`}
            />
          }
        />
      ))}
    </SettingsSection>
  );
}

/** A setting of core's that's on or off. */
function SettingSwitch({
  setting,
  search,
  label,
  description,
}: {
  setting: "calendarReminders" | "calendarMenuBar";
  search: SettingsSearchItemId;
  label: string;
  description: string;
}) {
  const [on, setOn] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    void settingsApi
      .get()
      .then((settings) => {
        if (active) setOn(settings[setting]);
      })
      .catch(() => {});
    const off = listen("settings:changed", (raw: unknown) => {
      const value = (raw as Partial<SyncSettings> | null)?.[setting];
      if (typeof value === "boolean") setOn(value);
    });
    return () => {
      active = false;
      off();
    };
  }, [setting]);

  const update = (next: boolean) => {
    setOn(next);
    void settingsApi.set({ [setting]: next }).catch((error: unknown) => {
      setOn(!next);
      toast.error(`Could not save: ${error instanceof Error ? error.message : String(error)}`);
    });
  };

  return (
    <SettingsRow
      {...searchableSetting(search)}
      description={description}
      control={
        <Switch
          checked={on ?? false}
          disabled={on === null}
          onCheckedChange={update}
          aria-label={label}
        />
      }
    />
  );
}

const MENU_BAR_HOURS = [1, 3, 6, 12, 24].map((hours) => ({
  value: String(hours),
  label: hours === 1 ? "1 hour" : `${hours} hours`,
}));

function MenuBarHoursRow() {
  const [hours, setHours] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    void settingsApi
      .get()
      .then((settings) => {
        if (active) setHours(settings.calendarMenuBarHours);
      })
      .catch(() => {});
    const off = listen("settings:changed", (raw: unknown) => {
      const value = (raw as Partial<SyncSettings> | null)?.calendarMenuBarHours;
      if (typeof value === "number") setHours(value);
    });
    return () => {
      active = false;
      off();
    };
  }, []);

  const update = (next: number) => {
    const before = hours;
    setHours(next);
    void settingsApi.set({ calendarMenuBarHours: next }).catch((error: unknown) => {
      setHours(before);
      toast.error(`Could not save: ${error instanceof Error ? error.message : String(error)}`);
    });
  };

  return (
    <SettingsRow
      {...searchableSetting("calendar-menu-bar-hours")}
      description="Otherwise the menu bar keeps its room: the meeting shows once it's this near, and while it's on."
      control={
        <SettingsSelect
          value={hours === null ? "" : String(hours)}
          onValueChange={(v) => update(Number(v))}
          options={MENU_BAR_HOURS}
          ariaLabel="Show when the next meeting is within"
        />
      }
    />
  );
}

export function CalendarPane() {
  const prefs = useCalendarPreferences();
  return (
    <SettingsPageContainer title="Calendar">
      <SettingsSection title="Notifications">
        <SettingSwitch
          setting="calendarReminders"
          search="calendar-reminders"
          label="Event reminders"
          description="Notifications for events on your own calendars that are shown, when each event says (as set in Google Calendar or Outlook, or in the event here). Join a call from one."
        />
        {features.menuBar ? (
          <SettingSwitch
            setting="calendarMenuBar"
            search="calendar-menu-bar"
            label="Next meeting in the menu bar"
            description="Your next meeting and how long until it starts, in the menu bar. Its menu lists today's and tomorrow's events: open one, or join its call."
          />
        ) : null}
        {features.menuBar ? <MenuBarHoursRow /> : null}
      </SettingsSection>
      <ConferencingSection meetingsByDefault={prefs.meetingsByDefault} off={prefs.off} />
    </SettingsPageContainer>
  );
}

/** How the calendar looks: Appearance's Calendar section. */
export function CalendarLookSection() {
  const prefs = useCalendarPreferences();
  return (
    <SettingsSection title="Calendar">
      <SettingsRow
        {...searchableSetting("calendar-week-start")}
        resetAction={reset(prefs, "weekStart", "start of week")}
        description="The first day of the week in the week and month views, and the small month."
        control={
          <SettingsSelect
            value={prefs.weekStart}
            onValueChange={(v) => setCalendarPreference("weekStart", v as WeekStart)}
            options={WEEK_START_OPTIONS}
            ariaLabel="Start of week"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("calendar-weekends")}
        resetAction={reset(prefs, "showWeekends", "show weekends")}
        description="Off, the week and month views show only weekdays."
        control={
          <Switch
            checked={prefs.showWeekends}
            onCheckedChange={(checked) => setCalendarPreference("showWeekends", checked)}
            aria-label="Show weekends"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("calendar-week-numbers")}
        resetAction={reset(prefs, "showWeekNumbers", "show week numbers")}
        description="In the week, day and month views, and the small month."
        control={
          <Switch
            checked={prefs.showWeekNumbers}
            onCheckedChange={(checked) => setCalendarPreference("showWeekNumbers", checked)}
            aria-label="Show week numbers"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("calendar-declined")}
        resetAction={reset(prefs, "showDeclined", "show declined events")}
        description="Invitations you said no to, struck through."
        control={
          <Switch
            checked={prefs.showDeclined}
            onCheckedChange={(checked) => setCalendarPreference("showDeclined", checked)}
            aria-label="Show declined events"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("calendar-time-format")}
        resetAction={reset(prefs, "timeFormat", "time format")}
        description="How times read on the calendar and its events."
        control={
          <SettingsSelect
            value={prefs.timeFormat}
            onValueChange={(v) => setCalendarPreference("timeFormat", v as TimeFormat)}
            options={TIME_FORMAT_OPTIONS}
            ariaLabel="Time format"
          />
        }
      />
    </SettingsSection>
  );
}

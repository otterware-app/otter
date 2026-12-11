import { useSyncExternalStore } from "react";
import { setSyncedPreference } from "@otter/client/preferences";

export type WeekStart = "auto" | "sunday" | "monday" | "saturday";
export type TimeFormat = "auto" | "12" | "24";
export type MenuBarIcon = "outline" | "filled" | "none";

export type Teammate = { email: string; name: string };
export type Team = { id: string; name: string; members: Teammate[] };

export type CalendarPreferences = {
  weekStart: WeekStart;
  showWeekends: boolean;
  showWeekNumbers: boolean;
  showDeclined: boolean;
  timeFormat: TimeFormat;
  meetingsByDefault: string[];
  /** Where new events go (a calendarKey), picked in the sidebar; empty, the first primary one. */
  defaultCalendar: string;
  colors: Record<string, string>;
  teams: Team[];
  /** Calendars, people and groups turned on or off by hand (by key); the rest follow their source. */
  shown: Record<string, boolean>;
  /** Accounts whose calendar isn't used, by id (Settings → Accounts); core follows it too. */
  off: string[];
  /** As Notion Calendar: the next meeting counting down, once it's within `menuBarMeetingHours`. */
  menuBarNextMeeting: boolean;
  menuBarMeetingHours: number;
  menuBarIcon: MenuBarIcon;
  menuBarMonth: boolean;
  menuBarWeekday: boolean;
  /** Text beside the menu bar icon, a date pattern ("EEE d MMM HH:mm"); empty, none. */
  menuBarClock: string;
  menuBarMeetingDot: boolean;
  /** Days the menu bar's agenda lists from the picked one; 0 hides it. */
  menuBarAgendaDays: number;
  menuBarChime: boolean;
};

export const CALENDAR_DEFAULTS: CalendarPreferences = {
  weekStart: "auto",
  showWeekends: true,
  showWeekNumbers: true,
  showDeclined: true,
  timeFormat: "auto",
  meetingsByDefault: [],
  defaultCalendar: "",
  colors: {},
  teams: [],
  shown: {},
  off: [],
  menuBarNextMeeting: true,
  menuBarMeetingHours: 12,
  menuBarIcon: "none",
  menuBarMonth: false,
  menuBarWeekday: false,
  menuBarClock: "",
  menuBarMeetingDot: true,
  menuBarAgendaDays: 7,
  menuBarChime: false,
};

const KEYS = {
  weekStart: "calendar:week-start",
  showWeekends: "calendar:show-weekends",
  showWeekNumbers: "calendar:show-week-numbers",
  showDeclined: "calendar:show-declined",
  timeFormat: "calendar:time-format",
  meetingsByDefault: "calendar:meetings-by-default",
  defaultCalendar: "calendar:default-calendar",
  colors: "calendar:colors",
  teams: "calendar:teams",
  shown: "calendar:shown",
  off: "calendar:off",
  menuBarNextMeeting: "calendar:menu-bar-next-meeting",
  menuBarMeetingHours: "calendar:menu-bar-meeting-hours",
  menuBarIcon: "calendar:menu-bar-icon",
  menuBarMonth: "calendar:menu-bar-month",
  menuBarWeekday: "calendar:menu-bar-weekday",
  menuBarClock: "calendar:menu-bar-clock",
  menuBarMeetingDot: "calendar:menu-bar-meeting-dot",
  menuBarAgendaDays: "calendar:menu-bar-agenda-days",
  menuBarChime: "calendar:menu-bar-chime",
} as const;

const WEEK_STARTS = new Set<string>(["auto", "sunday", "monday", "saturday"]);
const TIME_FORMATS = new Set<string>(["auto", "12", "24"]);
const MENU_BAR_ICONS = new Set<string>(["outline", "filled", "none"]);

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function readList(key: string): string[] {
  try {
    const value: unknown = JSON.parse(readStorage(key) ?? "[]");
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function readRecord(key: string): Record<string, string> {
  try {
    const value: unknown = JSON.parse(readStorage(key) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter((e): e is [string, string] => typeof e[1] === "string"),
    );
  } catch {
    return {};
  }
}

function readShown(): Record<string, boolean> {
  try {
    const value: unknown = JSON.parse(readStorage(KEYS.shown) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter((e): e is [string, boolean] => typeof e[1] === "boolean"),
    );
  } catch {
    return {};
  }
}

const isTeammate = (t: unknown): t is Teammate =>
  !!t && typeof (t as Teammate).email === "string" && typeof (t as Teammate).name === "string";

function readTeams(): Team[] {
  try {
    const value: unknown = JSON.parse(readStorage(KEYS.teams) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.flatMap((t) =>
      t && typeof t.id === "string" && typeof t.name === "string" && Array.isArray(t.members)
        ? [{ id: t.id, name: t.name, members: t.members.filter(isTeammate) }]
        : [],
    );
  } catch {
    return [];
  }
}

function readCount(key: "menuBarAgendaDays" | "menuBarMeetingHours", min: number, max: number) {
  const value = Number(readStorage(KEYS[key]) ?? NaN);
  return Number.isInteger(value) && value >= min && value <= max ? value : CALENDAR_DEFAULTS[key];
}

function read(): CalendarPreferences {
  const weekStart = readStorage(KEYS.weekStart) as WeekStart;
  const timeFormat = readStorage(KEYS.timeFormat) as TimeFormat;
  const menuBarIcon = readStorage(KEYS.menuBarIcon) as MenuBarIcon;
  return {
    weekStart: WEEK_STARTS.has(weekStart) ? weekStart : CALENDAR_DEFAULTS.weekStart,
    showWeekends: readStorage(KEYS.showWeekends) !== "false",
    showWeekNumbers: readStorage(KEYS.showWeekNumbers) !== "false",
    showDeclined: readStorage(KEYS.showDeclined) !== "false",
    timeFormat: TIME_FORMATS.has(timeFormat) ? timeFormat : CALENDAR_DEFAULTS.timeFormat,
    meetingsByDefault: readList(KEYS.meetingsByDefault),
    defaultCalendar: readStorage(KEYS.defaultCalendar) ?? "",
    colors: readRecord(KEYS.colors),
    teams: readTeams(),
    shown: readShown(),
    off: readList(KEYS.off),
    menuBarNextMeeting: readStorage(KEYS.menuBarNextMeeting) !== "false",
    menuBarMeetingHours: readCount("menuBarMeetingHours", 1, 24),
    menuBarIcon: MENU_BAR_ICONS.has(menuBarIcon) ? menuBarIcon : CALENDAR_DEFAULTS.menuBarIcon,
    menuBarMonth: readStorage(KEYS.menuBarMonth) === "true",
    menuBarWeekday: readStorage(KEYS.menuBarWeekday) === "true",
    menuBarClock: readStorage(KEYS.menuBarClock) ?? "",
    menuBarMeetingDot: readStorage(KEYS.menuBarMeetingDot) !== "false",
    menuBarAgendaDays: readCount("menuBarAgendaDays", 0, 9),
    menuBarChime: readStorage(KEYS.menuBarChime) === "true",
  };
}

let current = read();
const listeners = new Set<() => void>();

function refresh(): void {
  const next = read();
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another device's (or another tab's) choice arrives as a storage event; unheard while none listened.
  if (listeners.size === 1) {
    window.addEventListener("storage", refresh);
    refresh();
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener("storage", refresh);
  };
}

export const calendarPreferences = (): CalendarPreferences => current;

export function useCalendarPreferences(): CalendarPreferences {
  return useSyncExternalStore(subscribe, calendarPreferences);
}

export function setCalendarPreference<K extends keyof CalendarPreferences>(
  key: K,
  value: CalendarPreferences[K],
): void {
  setSyncedPreference(KEYS[key], typeof value === "object" ? JSON.stringify(value) : String(value));
  refresh();
}

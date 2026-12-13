import type { MeetingService } from "./meetings.ts";
export type RsvpResponse = "accepted" | "declined" | "tentative";

export type CalendarEvent = {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string | null;
  description: string | null;
  status: "confirmed" | "tentative" | "cancelled";
  organizer: string | null;
  attendees: { email: string; name?: string; response: RsvpResponse | "needsAction" }[];
  response: RsvpResponse | "needsAction" | null;
  meetingLink: string | null;
  htmlLink: string | null;
  recurring: boolean;
  seriesId: string | null;
  /** Minutes before its start that it notifies; null: its calendar's defaults (`CalendarInfo.reminders`). */
  reminders: number[] | null;
};

export type Repeat = "daily" | "weekdays" | "weekly" | "monthly" | "yearly";

export type RespondOptions = { allEvents?: boolean; comment?: string };

export type CalendarInfo = {
  id: string;
  name: string;
  color: string | null;
  primary: boolean;
  writable: boolean;
  /** Turned off where it came from (Google's unchecked calendars). */
  hiddenByDefault: boolean;
  /** The mailbox's own, not someone else's shared with it or a subscription: only these remind. */
  owned: boolean;
  meetings: MeetingService | null;
  /** Minutes before its events' starts that they notify, unless an event says otherwise. */
  reminders: number[];
  /** How many notifications an event can have (Outlook: one). */
  reminderLimit: number;
};

export type BusyBlock = { start: string; end: string; title: string | null };

export type EventInput = {
  title?: string;
  start?: string;
  end?: string;
  allDay?: boolean;
  timeZone?: string;
  location?: string;
  description?: string;
  attendees?: string[];
  /** Adds the calendar's online meeting (Google Meet, Teams); false takes Meet off. */
  videoCall?: boolean;
  /** New events only: repeats from its start, without end. */
  repeat?: Repeat;
  /** Minutes before its start to notify, in place of the calendar's defaults. */
  reminders?: number[];
};

export type AccountCalendars = {
  accountId: string;
  calendars: CalendarInfo[];
  /** Only the primary calendar: the sign-in may not list the others yet. */
  needsAccess?: boolean;
  error?: "noAccess" | "failed";
};

export type CalendarRange =
  | { accountId: string; calendarId: string; events: CalendarEvent[] }
  | { accountId: string; calendarId: string; error: "noAccess" | "failed"; message: string };

export type TeammateSchedule = {
  email: string;
  accountId: string;
  blocks: BusyBlock[] | null;
  error?: "noAccess" | "failed";
};

type CalendarRef = { accountId: string; calendarId: string };
type EventRef = CalendarRef & { eventId: string };
type TimeRange = { from: string; to: string };

export interface CalendarOperations {
  schedule(params: TimeRange & { accountIds: string[]; emails: string[] }): TeammateSchedule[];
  listCalendars(params: { accountIds: string[] }): AccountCalendars[];
  listEvents(params: TimeRange & { calendars: CalendarRef[] }): CalendarRange[];
  sync(): void;
  createEvent(params: CalendarRef & { input: EventInput; notify?: boolean }): CalendarEvent;
  updateEvent(params: EventRef & { patch: EventInput; notify?: boolean }): CalendarEvent;
  deleteEvent(params: EventRef & { notify?: boolean }): void;
  respondToEvent(params: EventRef & RespondOptions & { response: RsvpResponse }): CalendarEvent;
}

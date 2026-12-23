import * as S from "effect/Schema";
import { Rpc, RpcGroup } from "effect/rpc";
import { array } from "./schema.ts";
import { CalendarFailure } from "../failures.ts";

const busyBlock = S.Struct({ start: S.String, end: S.String, title: S.NullOr(S.String) });
const teammateSchedule = S.Struct({
  email: S.String,
  accountId: S.String,
  blocks: S.NullOr(array(busyBlock)),
  error: S.optional(S.Literals(["failed", "noAccess"])),
});
const calendarInfo = S.Struct({
  id: S.String,
  name: S.String,
  color: S.NullOr(S.String),
  primary: S.Boolean,
  writable: S.Boolean,
  hiddenByDefault: S.Boolean,
  owned: S.Boolean,
  meetings: S.NullOr(S.Literals(["googleMeet", "teams"])),
  reminders: array(S.Finite),
  reminderLimit: S.Finite,
});
const accountCalendars = S.Struct({
  accountId: S.String,
  calendars: array(calendarInfo),
  needsAccess: S.optional(S.Boolean),
  error: S.optional(S.Literals(["failed", "noAccess"])),
});
const calendarRef = S.Struct({ accountId: S.String, calendarId: S.String });
const calendarEvent = S.Struct({
  id: S.String,
  title: S.String,
  start: S.String,
  end: S.String,
  allDay: S.Boolean,
  location: S.NullOr(S.String),
  description: S.NullOr(S.String),
  status: S.Literals(["cancelled", "confirmed", "tentative"]),
  organizer: S.NullOr(S.String),
  attendees: array(
    S.Struct({
      email: S.String,
      name: S.optional(S.String),
      response: S.Literals(["tentative", "accepted", "declined", "needsAction"]),
    }),
  ),
  response: S.NullOr(S.Literals(["tentative", "accepted", "declined", "needsAction"])),
  meetingLink: S.NullOr(S.String),
  htmlLink: S.NullOr(S.String),
  recurring: S.Boolean,
  seriesId: S.NullOr(S.String),
  reminders: S.NullOr(array(S.Finite)),
});
const calendarRange = S.Union([
  S.Struct({ accountId: S.String, calendarId: S.String, events: array(calendarEvent) }),
  S.Struct({
    accountId: S.String,
    calendarId: S.String,
    error: S.Literals(["failed", "noAccess"]),
    message: S.String,
  }),
]);
const eventInput = S.Struct({
  title: S.optional(S.String),
  start: S.optional(S.String),
  end: S.optional(S.String),
  allDay: S.optional(S.Boolean),
  timeZone: S.optional(S.String),
  location: S.optional(S.String),
  description: S.optional(S.String),
  attendees: S.optional(array(S.String)),
  videoCall: S.optional(S.Boolean),
  repeat: S.optional(S.Literals(["weekly", "monthly", "yearly", "daily", "weekdays"])),
  reminders: S.optional(array(S.Finite)),
});
const rsvpResponse = S.Literals(["tentative", "accepted", "declined"]);
const inviteReply = S.Struct({
  name: S.String,
  email: S.String,
  you: S.Boolean,
  response: rsvpResponse,
  comment: S.NullOr(S.String),
  noteInBody: S.Boolean,
});
const inviteSummary = S.Struct({
  uid: S.String,
  method: S.String,
  summary: S.String,
  start: S.NullOr(S.String),
  end: S.NullOr(S.String),
  allDay: S.Boolean,
  location: S.NullOr(S.String),
  organizer: S.NullOr(S.Struct({ name: S.String, email: S.String })),
  sequence: S.Finite,
  cancelled: S.Boolean,
  superseded: S.Boolean,
  updated: S.Boolean,
  movedFrom: S.NullOr(S.Struct({ start: S.NullOr(S.String), end: S.NullOr(S.String) })),
  reply: S.NullOr(inviteReply),
});
const calendarInvite = S.Struct({
  ...inviteSummary.fields,
  response: S.Literals(["tentative", "accepted", "declined", "needsAction"]),
  calendarAccess: S.Boolean,
  inCalendar: S.Boolean,
  added: S.Boolean,
  htmlLink: S.NullOr(S.String),
});

export const Calendar = RpcGroup.make(
  Rpc.make("calendar:schedule", {
    payload: S.Struct({
      from: S.String,
      to: S.String,
      accountIds: array(S.String),
      emails: array(S.String),
    }),
    success: array(teammateSchedule),
    error: CalendarFailure,
  }),
  Rpc.make("calendar:listCalendars", {
    payload: S.Struct({ accountIds: array(S.String) }),
    success: array(accountCalendars),
    error: CalendarFailure,
  }),
  Rpc.make("calendar:listEvents", {
    payload: S.Struct({ from: S.String, to: S.String, calendars: array(calendarRef) }),
    success: array(calendarRange),
    error: CalendarFailure,
  }),
  Rpc.make("calendar:sync", { error: CalendarFailure }),
  Rpc.make("calendar:createEvent", {
    payload: S.Struct({
      accountId: S.String,
      calendarId: S.String,
      input: eventInput,
      notify: S.optional(S.Boolean),
    }),
    success: calendarEvent,
    error: CalendarFailure,
  }),
  Rpc.make("calendar:updateEvent", {
    payload: S.Struct({
      accountId: S.String,
      calendarId: S.String,
      eventId: S.String,
      patch: eventInput,
      notify: S.optional(S.Boolean),
    }),
    success: calendarEvent,
    error: CalendarFailure,
  }),
  Rpc.make("calendar:deleteEvent", {
    payload: S.Struct({
      accountId: S.String,
      calendarId: S.String,
      eventId: S.String,
      notify: S.optional(S.Boolean),
    }),
    error: CalendarFailure,
  }),
  Rpc.make("calendar:respondToEvent", {
    payload: S.Struct({
      accountId: S.String,
      calendarId: S.String,
      eventId: S.String,
      allEvents: S.optional(S.Boolean),
      comment: S.optional(S.String),
      response: rsvpResponse,
    }),
    success: calendarEvent,
    error: CalendarFailure,
  }),
);
export const Invitations = RpcGroup.make(
  Rpc.make("calendar:readInvite", {
    payload: S.Struct({ accountId: S.String, messageId: S.String, cachedOnly: S.Boolean }),
    success: S.NullOr(inviteSummary),
    error: CalendarFailure,
  }),
  Rpc.make("calendar:getInvite", {
    payload: S.Struct({ accountId: S.String, messageId: S.String }),
    success: S.NullOr(calendarInvite),
    error: CalendarFailure,
  }),
  Rpc.make("calendar:respond", {
    payload: S.Struct({ accountId: S.String, messageId: S.String, response: rsvpResponse }),
    success: S.NullOr(calendarInvite),
    error: CalendarFailure,
  }),
  Rpc.make("calendar:addInvite", {
    payload: S.Struct({
      accountId: S.String,
      messageId: S.String,
      targetAccountId: S.String,
      calendarId: S.optional(S.String),
    }),
    success: S.NullOr(calendarInvite),
    error: CalendarFailure,
  }),
);

import type { RsvpResponse } from "@otter/contracts/calendar";

export type { RsvpResponse };

export type InviteSummary = {
  uid: string;
  method: string;
  summary: string;
  start: string | null;
  end: string | null;
  allDay: boolean;
  location: string | null;
  organizer: { name: string; email: string } | null;
  sequence: number;
  cancelled: boolean;
  /** A later message in the conversation changes or cancels it: that one is answered. */
  superseded: boolean;
  /** An earlier message in the conversation invited to the same event. */
  updated: boolean;
  /** The time the previous version had, when this one changed it. */
  movedFrom: { start: string | null; end: string | null } | null;
  /** An attendee's answer (METHOD:REPLY): the conversation shows it as one line. */
  reply: InviteReply | null;
};

export type CalendarInvite = InviteSummary & {
  response: RsvpResponse | "needsAction";
  calendarAccess: boolean;
  /** In the account's calendar, where Yes / No / Maybe answer it. */
  inCalendar: boolean;
  /** Added to a calendar from here. */
  added: boolean;
  htmlLink: string | null;
};

export type InviteReply = {
  name: string;
  email: string;
  you: boolean;
  response: RsvpResponse;
  comment: string | null;
  /** Exchange sends the note typed with an answer as the message's body, not in the .ics. */
  noteInBody: boolean;
};

export interface InvitationCalls {
  "calendar:readInvite"(params: {
    accountId: string;
    messageId: string;
    cachedOnly: boolean;
  }): InviteSummary | null;
  "calendar:getInvite"(params: { accountId: string; messageId: string }): CalendarInvite | null;
  "calendar:respond"(params: {
    accountId: string;
    messageId: string;
    response: RsvpResponse;
  }): CalendarInvite | null;
  "calendar:addInvite"(params: {
    accountId: string;
    messageId: string;
    targetAccountId: string;
    calendarId?: string;
  }): CalendarInvite | null;
}

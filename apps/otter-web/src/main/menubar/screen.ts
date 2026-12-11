import type { DraftEvent } from "../calendar/calendar-store";

/** What the menu bar's window shows: the month, one event, or a new event being written. */
export type Screen =
  | { kind: "days" }
  | { kind: "event"; ref: { accountId: string; calendarId: string; id: string } }
  | { kind: "new"; draft: DraftEvent };

/**
 * The window opens on the month, except over a new event being written: clicking away hides
 * the window (to copy an address from Mail, say), and the draft waits there.
 */
export const screenOnShow = (screen: Screen): Screen =>
  screen.kind === "new" ? screen : { kind: "days" };

/** An opened event that is gone (deleted, or moved by a sync) gives way to the month. */
export const eventGone = (screen: Screen, opened: unknown): boolean =>
  screen.kind === "event" && !opened;

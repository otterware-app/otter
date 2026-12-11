import { describe, expect, it } from "vite-plus/test";

import { withTimes, type CalendarEvent } from "../calendar/api";
import { MINUTE } from "../calendar/dates";
import { meetingSoon } from "./tray-icon";

const NOW = new Date(2026, 10, 30, 9, 0).getTime();

const event = (startMin: number, endMin: number, extra: Partial<CalendarEvent> = {}) =>
  withTimes("me@example.com", "primary", {
    id: "e",
    title: "Call",
    start: new Date(NOW + startMin * MINUTE).toISOString(),
    end: new Date(NOW + endMin * MINUTE).toISOString(),
    allDay: false,
    location: null,
    description: null,
    status: "confirmed",
    organizer: null,
    attendees: [],
    response: null,
    meetingLink: "https://meet.example/call",
    htmlLink: null,
    recurring: false,
    seriesId: null,
    reminders: null,
    ...extra,
  });

describe("meetingSoon", () => {
  it("is on from 10 minutes before a meeting until it ends", () => {
    expect(meetingSoon([event(10, 40)], NOW)).toBe(true);
    expect(meetingSoon([event(11, 40)], NOW)).toBe(false);
    expect(meetingSoon([event(-30, 5)], NOW)).toBe(true);
    expect(meetingSoon([event(-30, 0)], NOW)).toBe(false);
  });

  it("counts calls and guests, not a declined or plain event", () => {
    expect(meetingSoon([event(5, 30, { meetingLink: null })], NOW)).toBe(false);
    expect(
      meetingSoon(
        [
          event(5, 30, {
            meetingLink: null,
            attendees: [{ email: "ann@example.com", response: "accepted" }],
          }),
        ],
        NOW,
      ),
    ).toBe(true);
    expect(meetingSoon([event(5, 30, { response: "declined" })], NOW)).toBe(false);
  });
});

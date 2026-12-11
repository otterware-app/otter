import { describe, expect, it } from "vite-plus/test";

import { withTimes, type CalendarEvent } from "../calendar/api";
import { nextMeetingText } from "./next-meeting";

const NOW = new Date(2026, 11, 2, 9, 0).getTime();
const at = (hour: number, minute = 0, day = 0) =>
  new Date(2026, 11, 2 + day, hour, minute).getTime();
const event = (title: string, start: number, end: number, extra: Partial<CalendarEvent> = {}) =>
  withTimes("me@work.com", "primary", {
    id: title,
    title,
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    allDay: false,
    location: null,
    description: null,
    status: "confirmed",
    organizer: null,
    attendees: [],
    response: null,
    meetingLink: null,
    htmlLink: null,
    recurring: false,
    seriesId: null,
    reminders: null,
    ...extra,
  });

const standup = event("Standup", at(9, 30), at(9, 45));
const review = event("Design review", at(14), at(15));
const planning = event("Quarter planning with the whole product team", at(10, 0, 1), at(11, 0, 1));

describe("nextMeetingText", () => {
  it("counts down to the next meeting, then how long is left of it", () => {
    expect(nextMeetingText([review, standup], NOW, 12)).toBe("Standup in 30m");
    expect(nextMeetingText([standup, review], at(9, 40), 12)).toBe("Standup · 5m left");
    expect(nextMeetingText([standup, review], at(11, 15), 12)).toBe("Design review in 2h 45m");
    expect(nextMeetingText([review], at(13), 12)).toBe("Design review in 1h");
  });

  it("says nothing until a meeting is within the hours set, and shortens a long title", () => {
    expect(nextMeetingText([planning], at(16), 12)).toBe("");
    expect(nextMeetingText([planning], at(23), 12)).toBe("Quarter planning with t… in 11h");
    expect(nextMeetingText([review], at(10), 1)).toBe("");
    expect(nextMeetingText([review], at(13), 1)).toBe("Design review in 1h");
  });

  it("skips all-day, declined and cancelled events", () => {
    const allDay = event("Offsite", at(0), at(0, 0, 1), { allDay: true });
    const declined = event("Declined", at(9, 10), at(9, 20), { response: "declined" });
    const cancelled = event("Cancelled", at(9, 5), at(9, 20), { status: "cancelled" });
    expect(nextMeetingText([allDay, declined, cancelled, standup], NOW, 12)).toBe("Standup in 30m");
  });
});

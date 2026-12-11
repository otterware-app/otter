import { describe, expect, it } from "vite-plus/test";

import { eventGone, screenOnShow, type Screen } from "./screen";

const draft: Screen = {
  kind: "new",
  draft: {
    accountId: "me@example.com",
    calendarId: "primary",
    title: "Lunch",
    startMs: 0,
    endMs: 1,
    allDay: false,
  },
};
const opened: Screen = {
  kind: "event",
  ref: { accountId: "me@example.com", calendarId: "primary", id: "e" },
};

describe("screenOnShow", () => {
  it("keeps a new event being written", () => {
    expect(screenOnShow(draft)).toBe(draft);
  });

  it("goes back to the month from anything else", () => {
    expect(screenOnShow(opened)).toEqual({ kind: "days" });
    expect(screenOnShow({ kind: "days" })).toEqual({ kind: "days" });
  });
});

describe("eventGone", () => {
  it("is true when the opened event is no longer cached", () => {
    expect(eventGone(opened, null)).toBe(true);
  });

  it("is false while the event is there, or on other screens", () => {
    expect(eventGone(opened, { id: "e" })).toBe(false);
    expect(eventGone({ kind: "days" }, null)).toBe(false);
    expect(eventGone(draft, null)).toBe(false);
  });
});

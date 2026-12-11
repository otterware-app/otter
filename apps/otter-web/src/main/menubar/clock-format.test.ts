import { describe, expect, it } from "vite-plus/test";

import { weekNumber } from "../calendar/dates";
import { clockShowsSeconds, formatClock, parseClock } from "./clock-format";

// Monday 30 November 2026, 09:05:07.
const AT = new Date(2026, 10, 30, 9, 5, 7);
const PM = new Date(2026, 10, 30, 21, 5, 7);

describe("formatClock", () => {
  it("writes days, months and years", () => {
    expect(formatClock("d/dd M/MM y yy yyyy", new Date(2026, 1, 3), "en-US")).toBe(
      "3/03 2/02 2026 26 2026",
    );
    expect(formatClock("EEE d MMM", AT, "en-US")).toBe("Mon 30 Nov");
    expect(formatClock("EEEE, MMMM d", AT, "en-US")).toBe("Monday, November 30");
    expect(formatClock("E", AT, "en-US")).toBe("Mon");
  });

  it("writes the time on 24 and 12 hours", () => {
    expect(formatClock("H:mm HH:mm:ss", AT, "en-US")).toBe("9:05 09:05:07");
    expect(formatClock("h:mm a", PM, "en-US")).toBe("9:05 PM");
    expect(formatClock("hh:mm a", AT, "en-US")).toBe("09:05 AM");
    expect(formatClock("h a", new Date(2026, 10, 30, 0, 0), "en-US")).toBe("12 AM");
    expect(formatClock("m s", AT, "en-US")).toBe("5 7");
  });

  it("follows the locale's names", () => {
    const de = (options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat("de-DE", options).format(AT);
    expect(formatClock("EEE d MMM", AT, "de-DE")).toBe(
      `${de({ weekday: "short" })} 30 ${de({ month: "short" })}`,
    );
    expect(formatClock("EEEE", AT, "fr-FR")).toBe("lundi");
  });

  it("keeps quoted text and literals", () => {
    expect(formatClock("'Week' w", AT, "en-US")).toBe("Week 49");
    expect(formatClock("HH'h'mm", AT, "en-US")).toBe("09h05");
    expect(formatClock("h 'o''clock'", AT, "en-US")).toBe("9 o'clock");
    expect(formatClock("''", AT, "en-US")).toBe("'");
    expect(formatClock("d · MMM", AT, "en-US")).toBe("30 · Nov");
    expect(formatClock("", AT, "en-US")).toBe("");
  });

  it("writes the week as the calendar numbers it", () => {
    const day = new Date(2026, 0, 5);
    const week = weekNumber(day);
    expect(formatClock("w ww", day, "en-US")).toBe(`${week} ${String(week).padStart(2, "0")}`);
  });
});

describe("clockShowsSeconds", () => {
  it("looks at fields, not quoted text", () => {
    expect(clockShowsSeconds("HH:mm:ss")).toBe(true);
    expect(clockShowsSeconds("HH:mm 's'")).toBe(false);
    expect(clockShowsSeconds("EEE d MMM")).toBe(false);
  });

  it("parses runs of one letter as one field", () => {
    expect(parseClock("EEEd")).toEqual([
      { field: "E", count: 3 },
      { field: "d", count: 1 },
    ]);
  });
});

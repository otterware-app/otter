import { describe, expect, it } from "vite-plus/test";

import { addDays, dayKey, stepDays, visibleDays, weekNumber } from "./dates";

const keys = (days: Date[]) => days.map(dayKey);
const MONDAY = new Date(2026, 10, 2);

describe("weekdays only", () => {
  it("steps over weekends both ways", () => {
    expect(dayKey(stepDays(new Date(2026, 10, 6), 1, false))).toBe("2026-11-09");
    expect(dayKey(stepDays(MONDAY, -1, false))).toBe("2026-10-30");
    expect(dayKey(stepDays(new Date(2026, 10, 7), 0, false))).toBe("2026-11-09");
    expect(dayKey(stepDays(MONDAY, 3))).toBe("2026-11-05");
  });

  it("shows a week's five weekdays, from any day it leads with", () => {
    expect(keys(visibleDays("week", new Date(2026, 10, 4), true, false))).toEqual([
      "2026-11-04",
      "2026-11-05",
      "2026-11-06",
      "2026-11-09",
      "2026-11-10",
    ]);
  });

  it("leaves weekends out of the month", () => {
    const days = visibleDays("month", MONDAY, false, false);
    expect(days.length % 5).toBe(0);
    expect(days.some((d) => d.getDay() === 0 || d.getDay() === 6)).toBe(false);
  });
});

describe("weekNumber", () => {
  it("follows ISO 8601 when weeks start on Monday", () => {
    expect(weekNumber(new Date(2025, 11, 28), 1)).toBe(52);
    expect(weekNumber(new Date(2025, 11, 29), 1)).toBe(1);
    expect(weekNumber(new Date(2026, 0, 1), 1)).toBe(1);
    expect(weekNumber(new Date(2026, 11, 4), 1)).toBe(49);
    expect(weekNumber(new Date(2026, 11, 31), 1)).toBe(53);
    expect(weekNumber(new Date(2027, 0, 1), 1)).toBe(53);
    expect(weekNumber(new Date(2027, 0, 3), 1)).toBe(53);
    expect(weekNumber(new Date(2027, 0, 4), 1)).toBe(1);
    expect(weekNumber(new Date(2023, 0, 1), 1)).toBe(52);
    expect(weekNumber(new Date(2020, 11, 31), 1)).toBe(53);
    const mon = new Date(2026, 10, 30);
    for (let i = 0; i < 7; i++) expect(weekNumber(addDays(mon, i), 1)).toBe(49);
  });

  it("counts week 1 from Jan 1 when weeks start on Sunday or Saturday", () => {
    expect(weekNumber(new Date(2026, 0, 1), 0)).toBe(1);
    expect(weekNumber(new Date(2026, 11, 26), 0)).toBe(52);
    expect(weekNumber(new Date(2026, 11, 27), 0)).toBe(1);
    const sun = new Date(2026, 10, 29);
    for (let i = 0; i < 7; i++) expect(weekNumber(addDays(sun, i), 0)).toBe(49);

    const sat = new Date(2026, 10, 28);
    const satWeek = weekNumber(sat, 6);
    for (let i = 0; i < 7; i++) expect(weekNumber(addDays(sat, i), 6)).toBe(satWeek);
  });
});

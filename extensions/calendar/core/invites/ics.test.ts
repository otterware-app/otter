import { expect, it } from "vite-plus/test";
import { parseInvitation, eventInput } from "./ics.ts";

const parse = (properties: string[], zone: string[] = []) =>
  parseInvitation(
    [
      "BEGIN:VCALENDAR",
      "METHOD:REQUEST",
      ...zone,
      "BEGIN:VEVENT",
      "UID:appointment",
      ...properties,
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n"),
    "guest@example.test",
  );

it("unfolds escaped text and preserves an all-day duration across years", () => {
  const file = parse([
    "SUMMARY:Year-end\\,",
    "  review",
    "DTSTART;VALUE=DATE:20261231",
    "DURATION:P2D",
  ]);
  expect(eventInput(file!)).toMatchObject({
    title: "Year-end, review",
    start: "2026-12-31",
    end: "2027-01-02",
    allDay: true,
  });
});

it("uses the supplied timezone observances for an unknown Exchange zone", () => {
  const file = parse(
    ["DTSTART;TZID=Custom Office:20260712T093000", "DTEND;TZID=Custom Office:20260712T103000"],
    [
      "BEGIN:VTIMEZONE",
      "TZID:Custom Office",
      "BEGIN:STANDARD",
      "DTSTART:20241027T030000",
      "TZOFFSETTO:+0100",
      "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
      "END:STANDARD",
      "BEGIN:DAYLIGHT",
      "DTSTART:20240331T020000",
      "TZOFFSETTO:+0200",
      "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
      "END:DAYLIGHT",
      "END:VTIMEZONE",
    ],
  );
  expect(file?.invite).toMatchObject({
    start: "2026-07-12T07:30:00.000Z",
    end: "2026-07-12T08:30:00.000Z",
  });
});

it("can display a malformed date without sending the invalid time to a calendar", () => {
  const file = parse(["DTSTART;VALUE=DATE:invalid"]);
  expect(file?.invite.start).toBeNull();
  expect(() => eventInput(file!)).toThrow("no start time");
  expect(
    parseInvitation("BEGIN:VEVENT\r\nSUMMARY:No UID\r\nEND:VEVENT", "guest@example.test"),
  ).toBeNull();
});

const calendar = (...lines: string[]) =>
  parseInvitation(
    ["BEGIN:VCALENDAR", ...lines, "END:VCALENDAR"].join("\r\n"),
    "guest@example.test",
  );

it("reads the first event that says anything, and nothing after it", () => {
  const file = calendar(
    "METHOD:publish",
    "BEGIN:VEVENT",
    "END:VEVENT",
    "method:request",
    "begin:vevent",
    "UID:first",
    "METHOD:CANCEL",
    "end:vevent",
    "BEGIN:VEVENT",
    "UID:second",
    "END:VEVENT",
    "METHOD:CANCEL",
  );
  expect(file?.invite).toMatchObject({ uid: "first", method: "REQUEST", cancelled: false });
});

it("takes the method from after the event when it is the only one", () => {
  const file = calendar("BEGIN:VEVENT", "UID:first", "END:VEVENT", "METHOD:CANCEL");
  expect(file?.invite).toMatchObject({ method: "CANCEL", cancelled: true });
});

it("tells one zone's observances from another's", () => {
  const zone = (name: string, offset: string) => [
    "BEGIN:VTIMEZONE",
    `TZID:${name}`,
    "BEGIN:STANDARD",
    "TZID:Not the zone",
    "DTSTART:20200101T000000",
    `TZOFFSETTO:${offset}`,
    "END:STANDARD",
    "END:VTIMEZONE",
  ];
  const file = calendar(
    ...zone("Here Office", "+0100"),
    ...zone("There Office", "-0500"),
    "BEGIN:VEVENT",
    "UID:first",
    "DTSTART;TZID=Here Office:20260712T093000",
    "DTEND;TZID=There Office:20260712T093000",
    "END:VEVENT",
  );
  expect(file?.invite).toMatchObject({
    start: "2026-07-12T08:30:00.000Z",
    end: "2026-07-12T14:30:00.000Z",
  });
});

it("has no invitation in a file without an event", () => {
  expect(calendar("METHOD:REQUEST", "UID:first")).toBeNull();
});

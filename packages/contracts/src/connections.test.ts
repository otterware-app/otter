import { describe, expect, it } from "vite-plus/test";

import { grantsService, grantedServices } from "./connections.ts";
import { gmailScopes } from "./google.ts";

const google = (...names: string[]) =>
  names.map((name) => `https://www.googleapis.com/auth/${name}`).join(" ");

it("distinguishes older sign-ins, explicit refusals and providers with no calendar", () => {
  expect(grantsService({}, "calendar")).toBe(true);
  expect(grantsService({ services: [] }, "calendar")).toBe(false);
  expect(grantsService({ provider: "imap" }, "mail")).toBe(true);
  expect(grantsService({ provider: "imap" }, "calendar")).toBe(false);
  expect(grantsService({ provider: "outlook", services: ["calendar"] }, "mail")).toBe(false);
});

describe("grantedServices", () => {
  it("counts every calendar scope Otter asks for today", () => {
    expect(grantedServices(gmailScopes(["calendar"]).join(" "))).toEqual(["calendar"]);
    expect(grantedServices(google("calendar.calendarlist.readonly"))).toEqual(["calendar"]);
  });

  it("counts calendar grants from earlier sign-ins", () => {
    for (const name of ["calendar.readonly", "calendar.events.owned", "calendar"])
      expect(grantedServices(`openid ${google(name)}`)).toEqual(["calendar"]);
  });

  it("asks Google for exactly the calendar scopes Calendar uses", () => {
    expect(gmailScopes(["calendar"]).filter((s) => s.includes("calendar"))).toEqual([
      google("calendar.events"),
      google("calendar.calendarlist.readonly"),
      google("calendar.freebusy"),
    ]);
  });
});

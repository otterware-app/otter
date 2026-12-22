import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { setPlatform, type Platform } from "@otter/runtime/platform";
import {
  acquireQuota,
  budgetOf,
  quotaCost,
  reportQuotaExceeded,
  spentLastMinute,
} from "./quota.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-09-29T12:00:00Z") });
  let current: unknown;
  setPlatform({
    asyncContext: () => ({
      run: (value: unknown, fn: () => unknown) => {
        current = value;
        return fn();
      },
      get: () => current,
    }),
  } as unknown as Platform);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Gmail quota", () => {
  it.each([
    [1, "GET", "/profile"],
    [1, "GET", "/labels"],
    [1, "GET", "/labels/Label_1"],
    [5, "POST", "/labels"],
    [5, "DELETE", "/labels/Label_1"],
    [1, "GET", "/settings/sendAs"],
    [100, "PATCH", "/settings/sendAs/a%40b.test"],
    [2, "GET", "/history?startHistoryId=1"],
    [100, "POST", "/watch"],
    [50, "POST", "/stop"],
    [5, "GET", "/messages?maxResults=500"],
    [25, "POST", "/messages"],
    [100, "POST", "/messages/send"],
    [50, "POST", "/messages/batchDelete"],
    [50, "POST", "/messages/batchModify"],
    [50, "GET", "/messages/abc?format=full"],
    [50, "GET", "/messages/abc?fields=id&format=full"],
    [20, "GET", "/messages/abc?format=metadata&metadataHeaders=From"],
    [20, "GET", "/messages/abc?format=fuller"],
    [20, "GET", "/messages/abc/attachments/def"],
    [20, "POST", "/messages/abc/trash"],
    [5, "POST", "/messages/abc/untrash"],
    [5, "POST", "/messages/abc/modify"],
    [10, "DELETE", "/messages/abc"],
    [10, "GET", "/threads?q=hi"],
    [100, "GET", "/threads/abc?format=full"],
    [40, "GET", "/threads/abc?format=minimal"],
    [20, "POST", "/threads/abc/trash"],
    [10, "POST", "/threads/abc/untrash"],
    [10, "POST", "/threads/abc/modify"],
    [20, "DELETE", "/threads/abc"],
    [5, "GET", "/drafts?maxResults=500"],
    [10, "POST", "/drafts"],
    [100, "POST", "/drafts/send"],
    [20, "GET", "/drafts/d1?format=minimal"],
    [20, "GET", "/drafts/d1?format=full"],
    [15, "PUT", "/drafts/d1"],
    [10, "DELETE", "/drafts/d1"],
    [20, "GET", "/settings/filters"],
  ])("charges %i units for %s %s", (units, method, path) => {
    expect(quotaCost(method, path)).toBe(units);
  });

  it("brings a minute's budget down when Gmail refuses, then climbs back slowly", async () => {
    const account = "a@gmail.test";
    expect(budgetOf(account)).toBe(4800);
    for (let i = 0; i < 12; i++) await acquireQuota(account, 50);
    expect(spentLastMinute(account)).toBe(600);

    expect(reportQuotaExceeded(account, 0)).toBe(true);
    expect(budgetOf(account)).toBe(3840);
    expect(reportQuotaExceeded(account, 0)).toBe(false);
    expect(budgetOf(account)).toBe(3840);

    vi.setSystemTime(Date.now() + 10 * 60_000);
    expect(budgetOf(account)).toBe(4440);
    vi.setSystemTime(Date.now() + 60 * 60_000);
    expect(budgetOf(account)).toBe(5700);
  });

  it("never holds up what the user opened, though everything looks like the user's", async () => {
    const account = "c@gmail.test";
    for (let i = 0; i < 12; i++) await acquireQuota(account, 50);
    const queued = acquireQuota(account, 50).then(() => "queued");
    const opened = acquireQuota(account, 50, true).then(() => "opened");
    expect(await Promise.race([queued, opened])).toBe("opened");
    expect(spentLastMinute(account)).toBe(650);
    vi.setSystemTime(Date.now() + 60_000);
    await queued;
  });

  it("takes what was spent as the budget when that was most of it", async () => {
    const account = "b@gmail.test";
    for (let i = 0; i < 60; i++) {
      await acquireQuota(account, 50);
      vi.setSystemTime(Date.now() + 900);
    }
    expect(spentLastMinute(account)).toBe(3000);
    reportQuotaExceeded(account, 0);
    expect(budgetOf(account)).toBe(2700);
  });
});

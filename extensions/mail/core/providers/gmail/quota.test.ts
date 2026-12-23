import { testClock } from "@otter/runtime/testing";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/testing";
import { takeQuota, budgetOf, quotaCost, reportQuotaExceeded, spentLastMinute } from "./quota.ts";

let time: Awaited<ReturnType<typeof testClock>>;
beforeEach(async () => {
  time = await testClock();
  setTestHost({} as unknown as Platform);
});

afterEach(async () => {
  await time.close();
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
    expect(budgetOf(account, time.clock.currentTimeMillisUnsafe())).toBe(4800);
    for (let i = 0; i < 12; i++) await time.run(takeQuota(account, 50));
    expect(spentLastMinute(account, time.clock.currentTimeMillisUnsafe())).toBe(600);

    expect(reportQuotaExceeded(account, 0, time.clock.currentTimeMillisUnsafe())).toBe(true);
    expect(budgetOf(account, time.clock.currentTimeMillisUnsafe())).toBe(3840);
    expect(reportQuotaExceeded(account, 0, time.clock.currentTimeMillisUnsafe())).toBe(false);
    expect(budgetOf(account, time.clock.currentTimeMillisUnsafe())).toBe(3840);

    await time.adjust(10 * 60_000);
    expect(budgetOf(account, time.clock.currentTimeMillisUnsafe())).toBe(4440);
    await time.adjust(60 * 60_000);
    expect(budgetOf(account, time.clock.currentTimeMillisUnsafe())).toBe(5700);
  });

  it("never holds up what the user opened, though everything looks like the user's", async () => {
    const account = "c@gmail.test";
    for (let i = 0; i < 12; i++) await time.run(takeQuota(account, 50));
    const queued = time.run(takeQuota(account, 50)).then(() => "queued");
    const opened = time.run(takeQuota(account, 50, true)).then(() => "opened");
    expect(await Promise.race([queued, opened])).toBe("opened");
    expect(spentLastMinute(account, time.clock.currentTimeMillisUnsafe())).toBe(650);
    await time.adjust(60_000);
    await queued;
  });

  it("takes what was spent as the budget when that was most of it", async () => {
    const account = "b@gmail.test";
    for (let i = 0; i < 60; i++) {
      await time.run(takeQuota(account, 50));
      await time.adjust(900);
    }
    expect(spentLastMinute(account, time.clock.currentTimeMillisUnsafe())).toBe(3000);
    reportQuotaExceeded(account, 0, time.clock.currentTimeMillisUnsafe());
    expect(budgetOf(account, time.clock.currentTimeMillisUnsafe())).toBe(2700);
  });
});

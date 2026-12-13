import { describe, expect, it } from "vite-plus/test";
import { GMAIL_CAPABILITIES } from "@otter/contracts";
import type { MailAccount } from "@otter/client/mail/types";
import { searchOwner, searchAccounts, settledQuery } from "./scope";
import { searchKey } from "./keyboard";
import { activeMailboxes, queryDate, withDates, searchFilters } from "./filters";
import { frequentSenders } from "./people";

const a: MailAccount = {
  id: "a",
  name: "A",
  email: "a@example.test",
  sendAs: ["other@example.test"],
};
const b: MailAccount = {
  id: "b",
  name: "B",
  email: "b@example.test",
  capabilities: { ...GMAIL_CAPABILITIES, stars: false, categories: false },
};

describe("Mailbox search", () => {
  it("keeps a reordered profile but resets for a new mailbox or account copy", () => {
    expect(searchOwner("1", ["a", "b"])).toBe(searchOwner("1", ["b", "a"]));
    expect(searchOwner("1", ["a"])).not.toBe(searchOwner("2", ["a"]));
    expect(searchOwner("1", ["a"])).not.toBe(searchOwner("1", ["b"]));
    expect(searchOwner("1", ["a,b"])).not.toBe(searchOwner("1", ["a", "b"]));
    expect(searchAccounts(["a", "b"], ["b", "gone", "b"])).toEqual(["b"]);
    expect(searchAccounts(["a", "b"], ["gone"])).toEqual(["a", "b"]);
  });

  it("drops delayed terms on input and profile changes and applies only a matching commit immediately", () => {
    expect(settledQuery("", "old", "old")).toBe("");
    expect(settledQuery("current", "old")).toBe("");
    expect(settledQuery("current", "old", "old")).toBe("");
    expect(settledQuery("current", "old", "current")).toBe("current");
    expect(settledQuery("current", "current")).toBe("current");
  });

  it("does not commit or dismiss an unfinished composition or capture another control's key", () => {
    const event = { key: "Enter", isComposing: false, defaultPrevented: false };
    expect(searchKey(event, "  ")).toBeUndefined();
    expect(searchKey(event, "q")).toBe("commit");
    expect(searchKey({ ...event, isComposing: true }, "q")).toBeUndefined();
    expect(searchKey({ ...event, key: "Escape", defaultPrevented: true }, "q")).toBeUndefined();
    expect(searchKey({ ...event, key: "Escape" }, "q")).toBe("clear");
    expect(searchKey({ ...event, key: "Escape" }, "")).toBe("exit");
    expect(searchKey({ ...event, key: "ArrowDown" }, "q")).toBe("results");
  });

  it("gates filters on the participating providers and keeps a hidden active filter removable", () => {
    const active = activeMailboxes([a, b], ["missing", "b"]);
    expect(active.selected).toEqual([b]);
    expect(active.stars).toBe(false);
    expect(active.important).toBe(false);
    const filters = searchFilters(
      "is:important is:starred -is:unread",
      active.stars,
      active.important,
    );
    expect(filters.filter(({ active }) => active).map(({ label }) => label)).toEqual([
      "Flagged",
      "Important",
    ]);
    expect(filters.filter(({ hidden }) => hidden).map(({ label }) => label)).toEqual(["Important"]);
    expect(activeMailboxes([a, b], ["a", "b"]).stars).toBe(true);
  });

  it("replaces presets and dates without touching other operators", () => {
    const range = withDates(
      "report -before:2025/03/04 older_than:7d before:2025/03/04",
      "2026-03-01",
      "2026-04-04",
    );
    expect(range).toBe("report -before:2025/03/04 after:2026/03/01 before:2026/04/04");
    expect(queryDate(range, "before")).toBe("2026-04-04");
    expect(withDates(range, "", "2026-02-01")).toBe("report -before:2025/03/04 before:2026/02/01");
  });

  it("counts frequent senders only from the active inbox, ignoring own addresses and aliases", () => {
    const sender = { accountId: "a", fromName: "Chris", fromEmail: "Chris@example.test" };
    expect(
      frequentSenders(
        "a",
        [a, b],
        [
          { ...sender, accountId: "b", fromEmail: "wrong@example.test" },
          { ...sender, fromEmail: "Other@example.test" },
          { ...sender, fromEmail: b.email },
          sender,
          {
            ...sender,
            threadSenders: [
              { email: "chris@example.test", name: "C" },
              { email: a.email, name: "A" },
              { email: "d@example.test", name: "D" },
            ],
          },
        ],
      ),
    ).toEqual([
      { name: "Chris", email: "chris@example.test", count: 2 },
      { name: "D", email: "d@example.test", count: 1 },
    ]);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { MessageSummary } from "@otter/contracts/mail-model";
import { freeText, labelOf, matches, operatorsOf } from "./search-operators.ts";

vi.mock("../storage/mail-store.ts", () => ({
  getLabels: () => [
    { id: "INBOX", name: "Inbox" },
    { id: "Label_7", name: "Work/Big Client" },
  ],
}));

const NOW = new Date("2026-06-15T12:00:00Z").getTime();
const DAY = 86_400_000;
const me = "Ann@example.test";

const message: MessageSummary = {
  id: "m",
  threadId: "t",
  date: NOW - 3 * DAY,
  labelIds: ["INBOX"],
  threadLabelIds: ["INBOX", "SENT", "Label_7"],
  fromName: "Bob Stone",
  fromEmail: "bob@shop.test",
  threadSenders: [
    { name: "Bob Stone", email: "bob@shop.test" },
    { name: "Carol", email: "carol@bank.test" },
  ],
  to: "Ann <ann@example.test>",
  cc: "dan@example.test",
  subject: "Your Invoice",
  snippet: "",
  unread: false,
  threadUnread: true,
  starred: false,
  hasAttachments: false,
};

const found = (query: string, m: Partial<MessageSummary> = {}) =>
  operatorsOf(query).every((op) => matches(me, { ...message, ...m }, op) !== op.negated);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("Judging a cached thread by a search's operators", () => {
  it.each([
    ["is:unread", true],
    ["is:read", false],
    ["-is:read", true],
    ["is:starred", false],
    ["in:anywhere", true],
    ["in:sent", true],
    ["in:trash", false],
    ["-in:trash", true],
    ["label:work-big-client", true],
    ["label:label_7", true],
    ['label:"Work/Big Client"', true],
    ["label:nowhere", false],
    ["is:label_7", false],
    ["in:constructor", false],
    ["-in:tostring", true],
    ["from:STONE", true],
    ["from:carol", true],
    ["from:me", false],
    ["to:me", true],
    ["cc:dan", true],
    ["to:dan", true],
    ["to:carol", false],
    ["subject:invoice", true],
    ["subject:receipt", false],
    ["has:attachment", false],
    ["has:drive", true],
    ["older_than:2d", true],
    ["older_than:1w", false],
    ["newer_than:1w", true],
    ["newer_than:2d", false],
    ["newer_than:soon", true],
    ["after:2026/06/12", true],
    ["before:2026/06/12", false],
    ["before:someday", true],
  ])("%s", (query, expected) => {
    expect(found(query)).toBe(expected);
  });

  it("finds a star on the thread or among its labels", () => {
    expect(found("is:flagged", { threadStarred: true })).toBe(true);
    expect(found("is:starred", { threadLabelIds: ["STARRED"] })).toBe(true);
    expect(found("is:starred", { starred: true, threadStarred: false })).toBe(false);
  });

  it("lets a message through an operator it doesn't know", () => {
    expect(found("filename:pdf")).toBe(true);
    expect(found("constructor:x")).toBe(true);
  });

  it("requires every operator", () => {
    expect(found("from:bob subject:invoice")).toBe(true);
    expect(found("from:bob subject:receipt")).toBe(false);
  });
});

it("takes no built-in property name for a system label", () => {
  for (const op of operatorsOf("in:constructor is:constructor in:valueof in:__proto__"))
    expect(labelOf(me, op)).toBeNull();
});

it("leaves only the words that no operator covers", () => {
  expect(freeText('lunch from:bob subject:"big plan" -in:trash  friday')).toBe("lunch friday");
});

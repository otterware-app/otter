// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { SEARCH_MAILBOX } from "@otter/extension-mail/client/gmail-query";
import type { MailAccount } from "@otter/extension-mail/client/types";
import { OUTLOOK_CAPABILITIES } from "@otter/contracts";
import type { Space } from "../shell/spaces";
import { useMailView } from "./mail";

const mocks = vi.hoisted(() => ({ sync: vi.fn(), monochrome: false }));
vi.mock("@otter/extension-mail/client/hooks", () => ({ useAccountSync: mocks.sync }));
vi.mock("../theme/apply-theme", () => ({ useMonochromeTheme: () => mocks.monochrome }));
vi.mock("../extensions/workspaces", () => ({
  moduleOfSpace: (id: string) => (id === "__calendar__" ? { mode: "calendar" } : undefined),
}));
vi.mock("./use-routes", () => ({ useWindowRequest: vi.fn() }));
vi.mock("../app-api", () => ({ appApi: {} }));

const gmail: MailAccount = { id: "one", email: "one@example.test", name: "One", color: "#111111" };
const outlook: MailAccount = {
  ...gmail,
  id: "two",
  provider: "outlook",
  color: "#222222",
  capabilities: OUTLOOK_CAPABILITIES,
};
const accounts = [gmail, outlook];

const mailbox = { kind: "mailbox", id: "two", account: outlook } as Space;
const alias = {
  kind: "alias",
  id: "alias",
  account: outlook,
  alias: {
    id: "alias",
    name: "Alias",
    color: "#333333",
    parent: outlook,
    alias: { address: "alias@example.test" },
  },
} as Space;
const custom = {
  kind: "custom",
  id: "custom",
  custom: { id: "custom", name: "Custom", color: "#444444", rules: [] },
  members: [{ account: outlook, rules: [] }],
} as unknown as Space;
const calendar = { kind: "calendar", id: "__calendar__" } as Space;

type Loc = { label?: string; messageId?: string; account?: string; focusId?: string };
function view(space: Space | null, loc: Loc | null = {}) {
  const mailLoc = loc && {
    mailbox: space?.id ?? "one",
    label: "INBOX",
    messageId: null,
    account: null,
    focusId: null,
    ...loc,
  };
  return renderHook(() =>
    useMailView(
      { space, mailLoc } as unknown as Parameters<typeof useMailView>[0],
      { accounts } as unknown as Parameters<typeof useMailView>[1],
    ),
  ).result.current;
}
const accent = () => document.documentElement.style.getPropertyValue("--accent");

afterEach(() => {
  cleanup();
  mocks.monochrome = false;
  mocks.sync.mockClear();
});

it("lists, reads and writes with the mailbox in view", () => {
  expect(view(mailbox, { messageId: "m", focusId: "f" })).toMatchObject({
    listAccount: "two",
    readerAccount: "two",
    composeAccountId: "two",
    effectiveSpaceId: "two",
    selectedMessageId: "m",
    focusedMessageId: "f",
    listLabelId: "INBOX",
    alias: undefined,
    composeAddress: undefined,
    combined: null,
    spansMailboxes: false,
  });
  expect(mocks.sync).toHaveBeenLastCalledWith("two");
  expect(accent()).toBe("#222222");
});

it("starts with the first mailbox, before there is a place", () => {
  expect(view(null, null)).toMatchObject({
    listAccount: "one",
    readerAccount: "one",
    composeAccountId: "one",
    effectiveSpaceId: "one",
    selectedLabelId: "INBOX",
    selectedMessageId: null,
  });
});

it("shows an alias its parent's mail, but writes from its own address", () => {
  expect(view(alias)).toMatchObject({
    listAccount: "two",
    composeAccountId: "two",
    effectiveSpaceId: "alias",
    alias: { id: "alias" },
    composeAddress: "alias@example.test",
    listLabelId: "INBOX",
  });
  expect(accent()).toBe("#333333");
  expect(view(alias, { label: SEARCH_MAILBOX })).toMatchObject({
    alias: undefined,
    listLabelId: null,
  });
});

it("combines a custom mailbox's members, writing from the first", () => {
  expect(view(custom, { messageId: "m", account: "two" })).toMatchObject({
    listAccount: "one",
    readerAccount: "two",
    composeAccountId: "two",
    effectiveSpaceId: "custom",
    combined: { id: "custom:INBOX", name: "Inbox" },
    listLabelId: "INBOX",
    spansMailboxes: true,
  });
  expect(mocks.sync).toHaveBeenLastCalledWith(null);
  expect(accent()).toBe("#444444");
});

it("acts on the whole thread in a combined archive, where Gmail has no archive folder", () => {
  expect(view(custom, { label: "ARCHIVE", account: "one" }).listLabelId).toBeNull();
  expect(view(custom, { label: "ARCHIVE", account: "two" }).listLabelId).toBe("ARCHIVE");
  expect(view(mailbox, { label: "ARCHIVE" }).listLabelId).toBe("ARCHIVE");
});

it("has no message or label to act on in another module", () => {
  expect(view(calendar, { label: "week", messageId: "event", focusId: "f" })).toMatchObject({
    selectedMessageId: null,
    focusedMessageId: null,
    listLabelId: null,
    spansMailboxes: true,
    listAccount: "one",
    composeAccountId: "one",
  });
});

it("leaves the accent to a monochrome theme", () => {
  mocks.monochrome = true;
  view(mailbox);
  expect(accent()).toBe("");
});

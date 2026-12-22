// @vitest-environment jsdom
import { cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { MailAccount } from "@otter/extension-mail/client/types";
import { SEARCH_MAILBOX } from "@otter/extension-mail/client/gmail-query";
import { useHomeRoutes } from "./use-routes";

const route = vi.hoisted(() => ({
  mailbox: "shared",
  label: "INBOX",
  messageId: "message" as string | null,
  settings: false,
  navigate: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ history: { block: () => () => {} } }),
  useNavigate: () => route.navigate,
  useMatch: ({ from }: { from: string }) => {
    if (route.settings)
      return from === "/mail/settings/$pane"
        ? { params: { pane: "accounts" }, search: {} }
        : undefined;
    const path = route.mailbox.startsWith("__")
      ? "/mail/$space/$label"
      : "/mail/mail/$mailbox/$label";
    if (from !== (route.messageId ? path + "/$messageId" : path)) return;
    return {
      params: { mailbox: route.mailbox, label: route.label, messageId: route.messageId },
      search: { message: "focused" },
    };
  },
}));
vi.mock("@otter/client/bridge", () => ({ listen: () => () => {} }));
vi.mock("../extensions/workspaces", () => ({
  moduleOfSpace: (id: string) =>
    id === "__studio__"
      ? {
          id: "studio",
          mode: "workspace:studio",
          manifest: { home: "today" },
          workspace: { acceptsLocation: (label: string) => ["today", "search"].includes(label) },
        }
      : undefined,
}));
const saveLastLocation = vi.hoisted(() => vi.fn());
vi.mock("./last-location", () => ({ loadLastLocation: () => null, saveLastLocation }));
vi.mock("../modules/installed-preferences", () => ({ installedPreferences: () => "installed" }));
vi.mock("../app-api", () => ({
  appApi: { getSettingsTarget: async () => null, takePendingMailto: async () => null },
}));

function useLocation(username?: string) {
  const account: MailAccount = {
    id: "shared",
    email: "shared@example.test",
    name: "Shared",
    imap: username
      ? {
          username,
          imap: { host: "in.test", port: 993, security: "tls" },
          smtp: { host: "out.test", port: 587, security: "starttls" },
        }
      : undefined,
  };
  return useHomeRoutes(
    {
      accounts: username ? [account] : [],
      tabs: [],
      aliases: username
        ? [
            {
              id: "alias",
              name: "Alias",
              color: "red",
              parent: account,
              alias: { address: "alias@example.test" },
            },
          ]
        : [],
      isLoading: !username,
      move: () => {},
    },
    !!username,
  );
}
afterEach(() => {
  cleanup();
  Object.assign(route, {
    settings: false,
    mailbox: "shared",
    label: "INBOX",
    messageId: "message",
  });
  route.navigate.mockClear();
  saveLastLocation.mockClear();
});

it.each(["shared", "alias"])(
  "keeps a direct %s link through startup but drops it on mailbox replacement",
  (mailbox) => {
    route.mailbox = mailbox;
    const { result, rerender } = renderHook(useLocation, {
      initialProps: undefined as string | undefined,
    });
    expect(result.current.initialized).toBe(false);
    rerender("first");
    expect(result.current.mailLoc).toMatchObject({ messageId: "message", focusId: "focused" });
    rerender("first");
    expect(route.navigate).not.toHaveBeenCalled();
    rerender("other");
    expect(result.current.mailLoc).toMatchObject({
      mailbox,
      label: "INBOX",
      messageId: null,
      focusId: null,
    });
    expect(route.navigate).toHaveBeenLastCalledWith({
      href: "/mail/" + mailbox + "/INBOX",
      replace: true,
    });
    route.messageId = null;
    rerender("other");
    route.messageId = "message";
    rerender("other");
    expect(result.current.mailLoc?.messageId).toBe("message");
  },
);

it("returns from Settings to the list if the mailbox was replaced behind it", () => {
  const { result, rerender } = renderHook(useLocation, { initialProps: "first" });
  route.settings = true;
  rerender("first");
  expect(result.current.mailLoc?.messageId).toBe("message");
  rerender("other");
  expect(route.navigate).not.toHaveBeenCalled();
  result.current.leaveSettings();
  expect(route.navigate).toHaveBeenLastCalledWith({ href: "/mail/shared/INBOX" });
});

it("keeps focus while a Settings search handles Escape, then lets the empty field blur", () => {
  route.settings = true;
  renderHook(useLocation, { initialProps: "first" });
  const search = document.body.appendChild(document.createElement("input"));
  try {
    search.focus();
    search.setAttribute("data-own-escape", "");
    fireEvent.keyDown(search, { key: "Escape" });
    expect(document.activeElement).toBe(search);
    search.removeAttribute("data-own-escape");
    fireEvent.keyDown(search, { key: "Escape" });
    expect(document.activeElement).not.toBe(search);
    expect(route.navigate).not.toHaveBeenCalled();
  } finally {
    search.remove();
  }
});

it("lets each workspace validate its own deep links and clear stale mail metadata", () => {
  route.mailbox = "__studio__";
  route.label = "search";
  const { result, rerender } = renderHook(useLocation, { initialProps: "first" });
  expect(result.current.mailLoc).toEqual({
    mailbox: "__studio__",
    label: "search",
    messageId: "message",
    account: null,
    focusId: null,
  });
  expect(route.navigate).toHaveBeenLastCalledWith({
    href: "/studio/search/message",
    replace: true,
  });
  route.label = "removed";
  rerender("first");
  expect(result.current.mailLoc).toMatchObject({ label: "today", messageId: null });
  expect(route.navigate).toHaveBeenLastCalledWith({ href: "/studio/today", replace: true });
});

it("keeps the list's scroll only when choosing a message in the list shown", () => {
  route.messageId = null;
  const { result } = renderHook(useLocation, { initialProps: "first" });
  result.current.go({ messageId: "next" });
  expect(route.navigate).toHaveBeenLastCalledWith({
    href: "/mail/shared/INBOX/next",
    replace: false,
    resetScroll: false,
  });
  result.current.go({ label: "SENT", messageId: "next" }, true);
  expect(route.navigate).toHaveBeenLastCalledWith({
    href: "/mail/shared/SENT/next",
    replace: true,
    resetScroll: true,
  });
  result.current.go({ label: "SENT" });
  expect(route.navigate.mock.lastCall![0].resetScroll).toBe(true);
});

it("remembers the place, but not a mailbox's search", () => {
  const { rerender } = renderHook(useLocation, { initialProps: "first" });
  expect(saveLastLocation).toHaveBeenLastCalledWith(
    { accountId: "shared", labelId: "INBOX" },
    "installed",
  );
  route.label = SEARCH_MAILBOX;
  rerender("first");
  expect(saveLastLocation).toHaveBeenCalledOnce();
});

it("returns a custom mailbox to its inbox from a folder it doesn't have, or a mailbox that left", () => {
  const account: MailAccount = { id: "one", email: "one@example.test", name: "One" };
  const custom = { id: "custom", name: "Custom", rules: [] };
  const mailboxes = {
    accounts: [account],
    tabs: [{ id: "custom", custom, members: [] }],
    aliases: [],
    isLoading: false,
    move: () => {},
  } as unknown as Parameters<typeof useHomeRoutes>[0];
  Object.assign(route, { mailbox: "custom", label: "Label_1", messageId: null });
  const { result, rerender } = renderHook(() => useHomeRoutes(mailboxes, true));
  expect(result.current.space?.kind).toBe("custom");
  expect(route.navigate).toHaveBeenLastCalledWith({ href: "/mail/custom/INBOX", replace: true });
  route.navigate.mockClear();
  for (const label of ["SENT", SEARCH_MAILBOX]) {
    route.label = label;
    rerender();
  }
  expect(route.navigate).not.toHaveBeenCalled();
  route.mailbox = "gone";
  rerender();
  expect(route.navigate).toHaveBeenLastCalledWith({ href: "/mail/one/INBOX", replace: true });
});

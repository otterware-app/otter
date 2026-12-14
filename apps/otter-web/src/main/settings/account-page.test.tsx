// @vitest-environment jsdom
import { OUTLOOK_CAPABILITIES } from "@otter/contracts";
import { cleanup, render } from "@testing-library/react";
import type { MailAccount } from "@otter/contracts/mail-model";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { AccountPage, AliasPage } from "./account-page";

const account: MailAccount = { id: "one", email: "one@example.test", name: "One" };
const services = vi.hoisted(() => ({ offered: ["mail", "calendar"], off: [] as string[] }));
vi.mock("@otter/client/connections", () => ({
  useConnectionProviders: () => ({ data: [{ source: "account", resources: services.offered }] }),
  useConnections: () => ({
    data: [
      {
        source: "account",
        id: account.id,
        resources: services.offered.map((kind) => ({ kind, granted: true, needs: [] })),
      },
    ],
  }),
  useConnectionSignIn: () => ({}),
  useDisconnectAccount: () => ({}),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@otter/extension-calendar/ui/preferences", () => ({
  useCalendarPreferences: () => ({ off: [] }),
}));
vi.mock("../mailboxes", () => ({ useMailboxArrangement: () => ({ off: services.off }) }));
vi.mock("@otter/extension-mail/client/api", () => ({ mailApi: {} }));
vi.mock("@otter/extension-mail/client/hooks", () => ({
  useSyncStatus: () => null,
  useAccounts: () => ({ data: [] }),
}));
vi.mock("@otter/extension-mail/ui/add-mailbox", () => ({
  ImapPasswordForm: () => "IMAP password",
}));
vi.mock("@otter/extension-mail/ui/sync-health", () => ({
  needsSignIn: (mailbox: MailAccount) => mailbox.signedOut,
  accountStatus: () => null,
  StatusText: () => "Sync status",
}));
vi.mock("./settings-catalog", () => ({ searchableSetting: (id: string) => ({ id }) }));
vi.mock("./account-appearance", () => ({ AccountAvatar: () => null, SignInState: () => null }));
vi.mock("./iphone-notifications", () => ({
  IPhoneNotifications: () => <span>iPhone notifications</span>,
}));
vi.mock("./mailbox-settings", () => ({
  MailboxEditor: () => <span>Mailbox editor</span>,
  AliasMailboxEditor: () => <span>Alias editor</span>,
}));

afterEach(() => {
  cleanup();
  services.off = [];
  services.offered = ["mail", "calendar"];
});

it("removes mailbox actions while keeping service switches and independent notification controls", () => {
  const view = render(<AccountPage account={account} />);
  expect(view.getByText("Mailbox editor")).toBeTruthy();
  services.off = [account.email];
  view.rerender(<AccountPage account={account} />);
  expect(view.queryByText("Mailbox editor")).toBeNull();
  expect(view.queryByText("Sync now")).toBeNull();
  expect(view.getByText("iPhone notifications")).toBeTruthy();
  expect(view.getByText("Mail")).toBeTruthy();
  expect(view.getByText("Calendar")).toBeTruthy();
  services.off = [];
  view.rerender(<AccountPage account={account} />);
  expect(view.getByText("Mailbox editor")).toBeTruthy();
});

it("shows the parent account instead of an unavailable alias editor", () => {
  const entry = {
    id: "alias@example.test",
    alias: { address: "alias@example.test" },
    parent: account,
    name: "Alias",
    color: "red",
  };
  const view = render(<AliasPage entry={entry} />);
  expect(view.getByText("Alias editor")).toBeTruthy();
  services.off = [account.email];
  view.rerender(<AliasPage entry={entry} />);
  expect(view.queryByText("Alias editor")).toBeNull();
  expect(view.getByText(account.email)).toBeTruthy();
  expect(view.getByText("Mail")).toBeTruthy();
});

it("keeps Calendar sign-in available without Mail and hides the IMAP password action", () => {
  services.offered = ["calendar"];
  const signedOut = { ...account, signedOut: true };
  const view = render(<AccountPage account={signedOut} />);
  expect(view.getByText("Sign in")).toBeTruthy();
  expect(view.getByText("Calendar")).toBeTruthy();
  expect(view.queryByText("Mailbox editor")).toBeNull();
  const server = { host: "example.test", port: 993, security: "tls" as const };
  const imap = { username: account.email, imap: server, smtp: server };
  view.rerender(<AccountPage account={{ ...signedOut, provider: "imap", imap }} />);
  expect(view.queryByText("IMAP password")).toBeNull();
  services.offered = ["mail"];
  view.rerender(<AccountPage account={{ ...signedOut, provider: "imap", imap }} />);
  expect(view.getByText("IMAP password")).toBeTruthy();
});

it("offers sharing on a signed-in Microsoft connection and keeps shared mailboxes under that sign-in", () => {
  const parent = { ...account, provider: "outlook" as const, capabilities: OUTLOOK_CAPABILITIES };
  const view = render(<AccountPage account={parent} />);
  expect(view.getByText("Add shared mailbox")).toBeTruthy();
  view.rerender(<AccountPage account={{ ...parent, signedOut: true }} />);
  expect(view.queryByText("Add shared mailbox")).toBeNull();
  view.rerender(
    <AccountPage
      account={{
        ...parent,
        id: "team@example.test",
        email: "team@example.test",
        sharedVia: account.email,
        services: ["mail"],
        capabilities: {
          ...OUTLOOK_CAPABILITIES,
          sharing: undefined,
          relayPush: false,
          calendar: false,
        },
      }}
    />,
  );
  expect(view.getByText("Shared through one@example.test on this device.")).toBeTruthy();
  expect(view.queryByText("iPhone notifications")).toBeNull();
  expect(view.queryByText("Add shared mailbox")).toBeNull();
  expect(view.queryByText("Calendar")).toBeNull();
});

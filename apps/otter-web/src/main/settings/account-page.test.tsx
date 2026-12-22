// @vitest-environment jsdom
import { OUTLOOK_CAPABILITIES } from "@otter/contracts";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { MailAccount } from "@otter/contracts/mail-model";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { AccountPage, AliasPage } from "./account-page";

const account: MailAccount = { id: "one", email: "one@example.test", name: "One" };
const services = vi.hoisted(() => ({ offered: ["mail", "calendar"], off: [] as string[] }));
const mocks = vi.hoisted(() => ({
  sync: null as { error?: string; syncing?: boolean } | null,
  navigate: vi.fn(),
  disconnect: vi.fn(),
  disconnecting: false,
  removeAccount: vi.fn(),
  syncAccount: vi.fn(),
  toastError: vi.fn(),
}));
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
  useDisconnectAccount: () => ({ mutateAsync: mocks.disconnect, isPending: mocks.disconnecting }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@otter/extension-calendar/ui/preferences", () => ({
  useCalendarPreferences: () => ({ off: [] }),
}));
vi.mock("../mailboxes", () => ({ useMailboxArrangement: () => ({ off: services.off }) }));
vi.mock("@otter/extension-mail/client/api", () => ({
  mailApi: { removeAccount: mocks.removeAccount, syncAccount: mocks.syncAccount },
}));
vi.mock("@otter/extension-mail/client/hooks", () => ({
  useSyncStatus: () => mocks.sync,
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
vi.mock("@otter/ui/components/toast", () => ({ toast: { error: mocks.toastError } }));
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
  vi.clearAllMocks();
  mocks.sync = null;
  mocks.disconnecting = false;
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

const shared: MailAccount = {
  ...account,
  id: "team@example.test",
  email: "team@example.test",
  provider: "outlook",
  sharedVia: account.email,
  services: ["mail"],
};
const statusActions = (view: ReturnType<typeof render>) =>
  ["Manage sign-in", "Sign in", "Sign in again", "IMAP password", "Sync now"].filter((label) =>
    view.queryByText(label),
  );

it("offers what the sign-in's status calls for", () => {
  const view = render(<AccountPage account={account} />);
  const actionsFor = (next: MailAccount, sync: typeof mocks.sync = null) => {
    mocks.sync = sync;
    view.rerender(<AccountPage account={next} />);
    return statusActions(view);
  };
  const server = { host: "example.test", port: 993, security: "tls" as const };
  const imap: MailAccount = {
    ...account,
    provider: "imap",
    imap: { username: account.email, imap: server, smtp: server },
  };
  expect(actionsFor(account)).toEqual(["Sync now"]);
  expect(actionsFor(account, { error: "Offline" })).toEqual(["Sign in again", "Sync now"]);
  expect(actionsFor(imap, { error: "Offline" })).toEqual(["Sync now"]);
  expect(actionsFor(shared, { error: "Offline" })).toEqual(["Sync now"]);
  expect(actionsFor({ ...shared, signedOut: true })).toEqual(["Manage sign-in"]);
  services.offered = [];
  expect(actionsFor(account)).toEqual([]);
  expect(actionsFor(shared)).toEqual([]);
});

it("holds Sync now while it syncs", async () => {
  mocks.syncAccount.mockRejectedValue(new Error("Offline"));
  const view = render(<AccountPage account={account} />);
  const button = () => view.getByText("Sync now").closest("button")!;
  fireEvent.click(button());
  expect(mocks.syncAccount).toHaveBeenCalledWith("one");
  expect(button().disabled).toBe(true);
  await waitFor(() => expect(button().disabled).toBe(false), { timeout: 2000 });
  mocks.sync = { syncing: true };
  view.rerender(<AccountPage account={account} />);
  expect(button().disabled).toBe(true);
});

it("removes a sign-in, or only the mailbox shared through it", async () => {
  mocks.disconnect.mockRejectedValueOnce(new Error("Offline")).mockResolvedValue(undefined);
  mocks.removeAccount.mockResolvedValue(undefined);
  const view = render(<AccountPage account={account} />);
  fireEvent.click(view.getByText("Remove…"));
  expect(view.getByText(/You can add the account again any time/)).toBeTruthy();
  fireEvent.click(view.getByText("Remove account"));
  await waitFor(() =>
    expect(mocks.toastError).toHaveBeenCalledWith("Couldn't remove one@example.test", {
      description: "Offline",
    }),
  );
  fireEvent.click(view.getByText("Remove…"));
  fireEvent.click(view.getByText("Remove account"));
  await waitFor(() =>
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/settings/$pane",
      params: { pane: "accounts" },
    }),
  );
  expect(mocks.disconnect).toHaveBeenCalledWith(account);
  view.rerender(<AccountPage account={{ ...account, provider: "outlook" }} />);
  fireEvent.click(view.getByText("Remove…"));
  expect(view.getByText(/This also removes shared mailboxes/)).toBeTruthy();
  view.rerender(<AccountPage account={shared} />);
  expect(view.getByText(/You’ll stay signed in to one@example.test/)).toBeTruthy();
  fireEvent.click(view.getByText("Remove mailbox"));
  await waitFor(() => expect(mocks.removeAccount).toHaveBeenCalledWith(shared.id));
});

it("keeps the removal dialog open until the account is gone, and after a failure", async () => {
  let fail = (_error: Error) => {};
  mocks.disconnect.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
  const view = render(<AccountPage account={account} />);
  fireEvent.click(view.getByRole("button", { name: "Remove…" }));
  fireEvent.click(view.getByRole("button", { name: "Remove account" }));
  await Promise.resolve();
  expect(view.getByRole("dialog")).toBeTruthy();
  fail(new Error("Offline"));
  await waitFor(() => expect(mocks.toastError).toHaveBeenCalled());
  expect(view.getByRole("dialog")).toBeTruthy();
  expect(mocks.navigate).not.toHaveBeenCalled();

  mocks.disconnect.mockResolvedValueOnce(undefined);
  await waitFor(() =>
    expect(view.getByRole("button", { name: "Remove account" })).toHaveProperty("disabled", false),
  );
  fireEvent.click(view.getByRole("button", { name: "Remove account" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(mocks.navigate).toHaveBeenCalledOnce();
});

it("removes an account once, though its dialog was closed and opened again meanwhile", () => {
  mocks.disconnecting = true;
  const view = render(<AccountPage account={account} />);
  fireEvent.click(view.getByRole("button", { name: "Remove…" }));
  fireEvent.click(view.getByRole("button", { name: "Removing…" }));
  expect(mocks.disconnect).not.toHaveBeenCalled();
});

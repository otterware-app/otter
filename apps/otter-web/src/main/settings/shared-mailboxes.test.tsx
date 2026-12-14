// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { SharedMailboxes, SharedFolders } from "./shared-mailboxes";

const mocks = vi.hoisted(() => ({
  listSharedMailboxes: vi.fn(),
  addSharedMailbox: vi.fn(),
  listSharedFolders: vi.fn(),
  setSharedFolder: vi.fn(),
  signIn: vi.fn(),
}));
vi.mock("@otter/client/connections", () => ({
  useConnectionSignIn: () => ({ mutateAsync: mocks.signIn }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@otter/extension-mail/client/api", () => ({ mailApi: mocks }));
vi.mock("@otter/extension-mail/client/hooks", () => ({ useAccounts: () => ({ data: [] }) }));
vi.mock("../mailboxes", () => ({ setMailboxOn: vi.fn() }));
vi.mock("@otter/ui/components/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const account = {
  id: "user@example.com",
  email: "user@example.com",
  name: "User",
  provider: "outlook" as const,
};
const team = { userId: "1", email: "team@example.com", name: "Team" };
const click = async (name: string | RegExp) =>
  fireEvent.click(await screen.findByRole("button", { name }));

it("asks once for directory consent and adds a mailbox from the next page", async () => {
  mocks.signIn.mockResolvedValue({ ...account, sharedMail: "directory" });
  mocks.listSharedMailboxes
    .mockResolvedValueOnce({ mailboxes: [], pageToken: "more" })
    .mockResolvedValueOnce({ mailboxes: [team] });
  mocks.addSharedMailbox.mockResolvedValue(team);
  render(<SharedMailboxes account={account} />);
  await click("Add…");
  await click("Find mailboxes");
  await click("Check next 20");
  await click(/team@example.com/);
  await click("Add mailbox");
  await waitFor(() =>
    expect(mocks.addSharedMailbox).toHaveBeenCalledWith(account.id, team.email, team.userId),
  );
  expect(mocks.signIn).toHaveBeenCalledExactlyOnceWith({ account, sharedMail: "directory" });
  expect(mocks.listSharedMailboxes).toHaveBeenLastCalledWith(account.id, "more");
});
it("keeps the address editable after access is denied and skips directory access", async () => {
  mocks.signIn.mockResolvedValue(account);
  mocks.addSharedMailbox.mockRejectedValue(new Error("Ask for Full Access"));
  render(<SharedMailboxes account={account} />);
  await click("Add…");
  fireEvent.change(await screen.findByRole("textbox"), { target: { value: team.email } });
  await click("Add mailbox");
  expect((await screen.findByRole("alert")).textContent).toContain("Full Access");
  expect(mocks.signIn).toHaveBeenCalledExactlyOnceWith({ account, sharedMail: "address" });
  expect(mocks.listSharedMailboxes).not.toHaveBeenCalled();
});
it("offers only unsynced folders for addition", async () => {
  mocks.listSharedFolders.mockResolvedValue([
    { path: "Team/Info", included: true },
    { path: "Team/Paid", included: false },
  ]);
  render(<SharedFolders account={{ ...account, provider: "imap" }} />);
  await click("Find folders");
  await click("Add folder");
  expect(mocks.setSharedFolder).toHaveBeenCalledExactlyOnceWith(account.id, "Team/Paid", true);
});

it("doesn't add a mailbox if the view closes during consent", async () => {
  let approve!: (result: typeof account) => void;
  const consent = new Promise<typeof account>((resolve) => {
    approve = resolve;
  });
  mocks.signIn.mockReturnValueOnce(consent);
  const view = render(<SharedMailboxes account={account} />);
  await click("Add…");
  fireEvent.change(await screen.findByRole("textbox"), { target: { value: team.email } });
  await click("Add mailbox");
  expect(mocks.signIn).toHaveBeenCalledOnce();
  view.unmount();
  approve(account);
  await consent;
  await Promise.resolve();
  expect(mocks.addSharedMailbox).not.toHaveBeenCalled();
});

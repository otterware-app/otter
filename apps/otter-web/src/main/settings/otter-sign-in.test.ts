import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { OtterAccountState } from "@otter/contracts";

import { createSignIn, showSignIn } from "./otter-sign-in";

const mocks = vi.hoisted(() => ({
  listAccounts: vi.fn(),
  cancelAddAccount: vi.fn(),
  getState: vi.fn(),
  signIn: vi.fn(),
  cancelSignIn: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@otter/client/otter-account", () => ({ otterApi: mocks }));
vi.mock("@otter/extension-mail/client/api", () => ({ mailApi: mocks }));
vi.mock("@otter/extension-mail/client/hooks", () => ({ useAddAccount: vi.fn() }));
vi.mock("@otter/ui/components/button", () => ({ Button: vi.fn() }));
vi.mock("@otter/ui/components/toast", () => ({ toast: { error: mocks.error } }));

const account: OtterAccountState = {
  user: { id: "a", email: "A@example.test", name: null, picture: null },
  accountDataId: "first",
  realtime: "connecting",
};
const replacement = { ...account, accountDataId: "second" };
const signedOut: OtterAccountState = { user: null, realtime: "off" };

function flow() {
  const gmail = vi.fn().mockResolvedValue(null);
  const outlook = vi.fn().mockResolvedValue(null);
  const changed = vi.fn();
  return { gmail, outlook, changed, ...createSignIn(gmail, outlook, changed) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.cancelSignIn.mockResolvedValue(undefined);
  mocks.cancelAddAccount.mockResolvedValue(undefined);
  mocks.getState.mockResolvedValue(account);
  mocks.signIn.mockResolvedValue(account);
  mocks.listAccounts.mockResolvedValue([]);
});

it("shows sign-in without a provider query, and keeps cancellation after account arrival", () => {
  expect(showSignIn({ account: null, pending: null })).toBe(false);
  expect(showSignIn({ account: signedOut, pending: null })).toBe(true);
  expect(showSignIn({ account, pending: "mailbox" })).toBe(true);
  expect(showSignIn({ account, pending: null })).toBe(false);
});

it("adds the matching mailbox once if absent, never repeating a connected mailbox", async () => {
  const login = flow();
  const first = login.start("otter", signedOut);
  const duplicate = login.start("otter", signedOut);
  await Promise.all([first, duplicate]);
  expect(mocks.signIn).toHaveBeenCalledOnce();
  expect(login.gmail).toHaveBeenCalledExactlyOnceWith("a@example.test");
  expect(login.changed.mock.calls).toEqual([["otter"], ["mailbox"], [null]]);
  mocks.listAccounts.mockResolvedValueOnce([{ email: "a@EXAMPLE.test" }]);
  await login.start("otter", signedOut);
  expect(login.gmail).toHaveBeenCalledOnce();
});

it("does not start a mailbox sign-in if Otter sign-in resolves after cancellation", async () => {
  const auth = deferred<OtterAccountState>();
  mocks.signIn.mockReturnValueOnce(auth.promise);
  const login = flow();
  const pending = login.start("otter", signedOut);
  login.cancel();
  auth.resolve(account);
  await pending;
  expect(mocks.cancelSignIn).toHaveBeenCalledOnce();
  expect(mocks.listAccounts).not.toHaveBeenCalled();
  expect(login.gmail).not.toHaveBeenCalled();
});

it("cancelling while checking mailboxes cannot stop another provider or trigger a new one", async () => {
  const checking = deferred<unknown[]>();
  mocks.listAccounts.mockReturnValueOnce(checking.promise);
  const login = flow();
  const pending = login.start("otter", signedOut);
  await Promise.resolve();
  expect(mocks.listAccounts).toHaveBeenCalledOnce();
  login.cancel();
  checking.resolve([]);
  await pending;
  expect(mocks.cancelSignIn).not.toHaveBeenCalled();
  expect(mocks.cancelAddAccount).not.toHaveBeenCalled();
  expect(login.gmail).not.toHaveBeenCalled();
});

it("checks the account copy before starting the automatic mailbox sign-in", async () => {
  const login = flow();
  mocks.getState.mockResolvedValueOnce(replacement);
  await login.start("otter", signedOut);
  expect(login.gmail).not.toHaveBeenCalled();
});

it("does not let a cancelled provider's result dismiss or report over a newer sign-in", async () => {
  const first = deferred<void>(),
    second = deferred<void>();
  const login = flow();
  login.outlook.mockReturnValueOnce(first.promise);
  login.gmail.mockReturnValueOnce(second.promise);
  const a = login.start("outlook", account);
  login.cancel();
  const b = login.start("gmail", account);
  first.reject(new Error("no longer the current flow"));
  await a;
  expect(login.changed).toHaveBeenLastCalledWith("gmail");
  expect(mocks.error).not.toHaveBeenCalled();
  login.accountChanged(replacement);
  expect(mocks.cancelAddAccount).toHaveBeenCalledTimes(2);
  second.resolve();
  await b;
  expect(login.changed).toHaveBeenLastCalledWith(null);
});

it("cancels the active mailbox, not the completed Otter sign-in, on leaving setup", async () => {
  const pending = deferred<void>();
  const login = flow();
  login.gmail.mockReturnValueOnce(pending.promise);
  const add = login.start("otter", signedOut);
  await vi.waitFor(() => expect(login.gmail).toHaveBeenCalledOnce());
  login.cancel(true);
  pending.reject(new Error("cancelled"));
  await add;
  expect(mocks.cancelAddAccount).toHaveBeenCalledOnce();
  expect(mocks.cancelSignIn).not.toHaveBeenCalled();
  expect(login.changed).toHaveBeenLastCalledWith("mailbox");
  expect(mocks.error).not.toHaveBeenCalled();
});

it("does not surface a delayed cancellation error after the next sign-in has settled", async () => {
  const auth = deferred<OtterAccountState>();
  const cancelling = deferred<void>();
  mocks.signIn.mockReturnValueOnce(auth.promise);
  mocks.cancelSignIn.mockReturnValueOnce(cancelling.promise);
  const login = flow();
  const first = login.start("otter", signedOut);
  login.cancel();
  await login.start("gmail", signedOut);
  cancelling.reject(new Error("no longer the current sign-in"));
  auth.resolve(account);
  await first;
  expect(mocks.error).not.toHaveBeenCalled();
});

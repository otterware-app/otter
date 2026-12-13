// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { useConnectionSignIn, useDisconnectAccount } from "@otter/client/connections";

const fixture = vi.hoisted(() => ({
  ipc: vi.fn(),
  changed: new Set<(next: unknown) => void>(),
  state: { accountDataId: "first", user: { id: "A" } } as {
    accountDataId?: string;
    user: { id: string } | null;
  },
}));
vi.mock("@otter/client/bridge", () => ({
  ipc: fixture.ipc,
  listen: (channel: string, handler: (next: unknown) => void) => {
    if (channel !== "otter:state") throw new Error("Unexpected subscription: " + channel);
    fixture.changed.add(handler);
    return () => fixture.changed.delete(handler);
  },
}));
vi.mock("@otter/client/otter-account", () => ({ useOtterAccount: () => fixture.state }));

const client = new QueryClient();
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

afterEach(() => {
  cleanup();
  client.clear();
  fixture.ipc.mockReset();
  fixture.state = { accountDataId: "first", user: { id: "A" } };
  expect(fixture.changed.size).toBe(0);
});

it("uses the same connection actions for account setup and removal without Mail", async () => {
  const { result } = renderHook(
    () => ({ signIn: useConnectionSignIn(), remove: useDisconnectAccount() }),
    { wrapper },
  );
  const account = { id: "personal@example.test", provider: "outlook" as const };
  await act(async () => {
    await result.current.signIn.mutateAsync({ provider: "google", services: ["calendar"] });
    await result.current.signIn.mutateAsync({ account, services: ["calendar"] });
    await result.current.remove.mutateAsync(account);
  });
  expect(fixture.ipc.mock.calls).toEqual([
    ["connections:connect", { provider: "google", services: ["calendar"], owner: "first" }],
    [
      "connections:reauthorize",
      { provider: "microsoft", id: account.id, services: ["calendar"], owner: "first" },
    ],
    ["connections:disconnect", { provider: "microsoft", id: account.id, owner: "first" }],
  ]);
});

it("discards consent arriving after another tab changes profile", async () => {
  const { result } = renderHook(useConnectionSignIn, { wrapper });
  let finish!: (value: unknown) => void;
  fixture.ipc.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await act(async () => {
    const operation = result.current.mutateAsync({ account: { id: "first@example.test" } });
    await Promise.resolve();
    for (const change of fixture.changed) change({ accountDataId: "second", user: { id: "B" } });
    finish({ id: "first@example.test" });
    await expect(operation).rejects.toThrow("account changed");
  });
  expect(fixture.ipc).toHaveBeenCalledWith(
    "connections:reauthorize",
    expect.objectContaining({ owner: "first" }),
  );
});

it("allows a standalone account but blocks mutations while a sign-in is expired", async () => {
  fixture.state = { user: null };
  const { result, rerender } = renderHook(useDisconnectAccount, { wrapper });
  const account = { id: "personal@example.test", provider: "imap" as const };
  await act(async () => {
    await result.current.mutateAsync(account);
  });
  expect(fixture.ipc).toHaveBeenCalledWith("connections:disconnect", {
    provider: "imap",
    id: account.id,
    owner: null,
  });
  fixture.state = { user: null, accountDataId: "expired" };
  rerender();
  await expect(result.current.mutateAsync(account)).rejects.toThrow("Sign in");
  expect(fixture.ipc).toHaveBeenCalledOnce();
});

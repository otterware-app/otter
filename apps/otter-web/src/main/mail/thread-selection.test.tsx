// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { mailApi } from "@otter/client/mail/api";
import { useAccounts, useThread } from "@otter/client/mail/hooks";
import { queryKeys } from "@otter/client/mail/query-keys";
import { useMailboxSelection } from "@otter/client/mail/selection";

vi.mock("@otter/client/bridge", async (original) => ({
  ...(await original<typeof import("@otter/client/bridge")>()),
  listen: () => () => {},
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("does not repeat a notification request against the new mailbox during the cache reset", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const mailbox = (username: string) => ({
    id: "shared",
    imap: {
      username,
      imap: { host: "in.test", port: 993 },
      smtp: { host: "out.test", port: 587 },
    },
  });
  client.setQueryData(queryKeys.accounts(), [mailbox("first")]);
  const read = vi.spyOn(mailApi, "getThread").mockResolvedValue([]);
  const { result, rerender } = renderHook(
    (tap: string) => {
      const account = useAccounts().data?.[0];
      const { changed } = useMailboxSelection(tap, account);
      const result = useThread(changed ? null : "shared", "thread", undefined, {
        hydrate: true,
        messageId: "message",
      });
      return { changed, data: result.data };
    },
    {
      initialProps: "old tap",
      wrapper: ({ children }: PropsWithChildren) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  await waitFor(() => expect(result.current.data).toEqual([]));
  act(() => {
    client.setQueryData(queryKeys.accounts(), [mailbox("replacement")]);
  });
  await waitFor(() => expect(result.current.changed).toBe(true));
  expect(read).toHaveBeenCalledOnce();
  rerender("new tap");
  await waitFor(() => expect(result.current.data).toEqual([]));
  expect(read).toHaveBeenCalledTimes(2);
});

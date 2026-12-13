// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { mailApi } from "@otter/client/mail/api";
import { queryKeys } from "@otter/client/mail/query-keys";
import type { MessageDetail } from "@otter/client/mail/types";
import { useListPrefetch } from "./use-list-prefetch";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each([false, true])(
  "only warms a reader if the mailbox stayed current (switched = %s)",
  async (switched) => {
    const client = new QueryClient();
    const mailbox = (username: string) => ({
      id: "a",
      imap: {
        username,
        imap: { host: "in.test", port: 993 },
        smtp: { host: "out.test", port: 587 },
      },
    });
    client.setQueryData(queryKeys.accounts(), [mailbox("original")]);
    const detail = { id: "m", threadId: "t", bodyText: "Private" } as MessageDetail;
    const batch = {
      messages: [{ accountId: "a", messageId: "m", detail }],
      threads: [{ accountId: "a", threadId: "t", messages: [detail] }],
    };
    let release!: () => void;
    const response = new Promise<typeof batch>((resolve) => {
      release = () => resolve(batch);
    });
    vi.spyOn(mailApi, "getCachedMessages").mockReturnValueOnce(response);
    renderHook(() => useListPrefetch([detail], "a"), {
      wrapper: ({ children }: PropsWithChildren) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    if (switched) client.setQueryData(queryKeys.accounts(), [mailbox("replacement")]);
    release();
    await response;
    expect(client.getQueryData(queryKeys.message("a", "m"))).toEqual(switched ? undefined : detail);
    expect(client.getQueryData(queryKeys.thread("a", "t"))).toEqual(
      switched ? undefined : [detail],
    );
  },
);

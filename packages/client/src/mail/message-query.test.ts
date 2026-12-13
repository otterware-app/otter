import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { messageQuery, prefetchMessage, queryKeys } from "./hooks.ts";
import type { MessageDetail } from "./types.ts";

const getMessage = vi.fn();
vi.mock("./api.ts", () => ({
  mailApi: {
    getMessage: (accountId: string, messageId: string, options?: { prefetch?: boolean }) =>
      getMessage(accountId, messageId, options),
  },
}));

beforeEach(() => {
  getMessage.mockReset();
});

function delayMessage() {
  let finish!: (detail: MessageDetail) => void;
  const pending = new Promise<MessageDetail>((resolve) => {
    finish = resolve;
  });
  getMessage.mockReturnValueOnce(pending);
  return finish;
}

describe("A message's body", () => {
  it("fails once, for the reader to offer Retry, instead of trying again behind a spinner", async () => {
    getMessage.mockRejectedValue(new Error("The request timed out."));
    const client = new QueryClient({ defaultOptions: { queries: { retry: 2, retryDelay: 0 } } });
    const observer = new QueryObserver(client, messageQuery("me@gmail.test", "m1"));
    const failed = new Promise((resolve) =>
      observer.subscribe((result) => result.isError && resolve(result.error)),
    );
    expect(await failed).toMatchObject({ message: "The request timed out." });
    expect(getMessage).toHaveBeenCalledTimes(1);
    expect(getMessage).toHaveBeenCalledWith("me@gmail.test", "m1", undefined);
  });

  it("prefetches with prefetch: true and lets an explicit open start immediately while prefetch is in flight", async () => {
    const finishPrefetch = delayMessage();
    const finishOpen = delayMessage();

    const client = new QueryClient();
    const prefetched = prefetchMessage(client, "me@gmail.test", "m2");
    expect(getMessage).toHaveBeenNthCalledWith(1, "me@gmail.test", "m2", { prefetch: true });

    // Opening the same message before prefetch completes must still call getMessage without prefetch.
    const observer = new QueryObserver(client, messageQuery("me@gmail.test", "m2"));
    const loaded = new Promise<MessageDetail | null>((resolve) =>
      observer.subscribe((result) => {
        if (result.isSuccess) resolve(result.data);
      }),
    );
    expect(getMessage).toHaveBeenCalledTimes(2);
    expect(getMessage).toHaveBeenNthCalledWith(2, "me@gmail.test", "m2", undefined);

    const openedDetail = { id: "m2", bodyText: "opened" } as MessageDetail;
    finishOpen(openedDetail);
    expect(await loaded).toEqual(openedDetail);

    // Late prefetch completion must not overwrite the explicit open's data.
    finishPrefetch({ id: "m2", bodyText: "stale prefetch" } as MessageDetail);
    await prefetched;
    expect(client.getQueryData(queryKeys.message("me@gmail.test", "m2"))).toEqual(openedDetail);
  });

  it.each([
    ["remove", "warm"],
    ["remove", "cold"],
    ["clear", "warm"],
    ["clear", "cold"],
  ])("does not restore a message after %s in a %s cache", async (action, initial) => {
    const client = new QueryClient();
    const key = queryKeys.message("a", "m");
    if (initial === "warm") {
      client.setQueryData(key, { id: "m", bodyText: "old" }, { updatedAt: 1 });
    }
    const finish = delayMessage();
    const hover = prefetchMessage(client, "a", "m");
    if (action === "remove") client.removeQueries({ queryKey: key, exact: true });
    else client.clear();
    finish({ id: "m", bodyText: "old preview" } as MessageDetail);
    await hover;
    expect(client.getQueryState(key)).toBeUndefined();
  });

  it("preserves an optimistic change with the same timestamp as the original data", async () => {
    const client = new QueryClient();
    const key = queryKeys.message("a", "m");
    const updatedAt = Date.now();
    client.setQueryData(key, { id: "m", unread: true }, { updatedAt });
    await client.invalidateQueries({ queryKey: key });
    const finish = delayMessage();
    const hover = prefetchMessage(client, "a", "m");
    client.setQueryData(key, { id: "m", unread: false }, { updatedAt });
    finish({ id: "m", unread: true } as MessageDetail);
    await hover;
    expect(client.getQueryData(key)).toEqual({ id: "m", unread: false });
  });

  it("warms a cold cache and skips the next hover while the result is fresh", async () => {
    const client = new QueryClient();
    getMessage.mockResolvedValue({ id: "m", bodyText: "preview" });
    await prefetchMessage(client, "a", "m");
    await prefetchMessage(client, "a", "m");
    expect(getMessage).toHaveBeenCalledTimes(1);
    expect(client.getQueryData(queryKeys.message("a", "m"))).toEqual({
      id: "m",
      bodyText: "preview",
    });
  });
});

import { testClock } from "@otter/runtime/testing";
import { ProviderNotFound } from "@otter/contracts/failures";
import { mailProvider } from "./mail-provider.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/test-host";
import { CurrentLane, type Lane } from "@otter/runtime/connections/requests";
import type { Opened } from "@otter/extension-mail/core/providers/provider";
import type { MessageDetail } from "@otter/contracts/mail-model";
import * as Effect from "effect/Effect";
import { openMessage as readMessage } from "@otter/extension-mail/core/open-message";

const openMessage = (...args: Parameters<typeof readMessage>) => timer.run(readMessage(...args));

const forgetMessage = vi.hoisted(() => vi.fn());
let signal: AbortSignal | undefined;
const provider = {
  kind: "gmail",
  currentMessageId: vi.fn<(accountId: string, id: string) => string>((_accountId, id) => id),
  getMessage: vi.fn<(accountId: string, id: string, opened?: Opened) => Promise<MessageDetail>>(),
};
const cached = new Map<string, MessageDetail>();
const logged: unknown[] = [];
const lanes: (Lane | undefined)[] = [];

vi.mock("@otter/extension-mail/core/providers/index", () => ({
  providerFor: () => {
    const { getMessage, ...rest } = mailProvider(provider);
    return {
      ...rest,
      getMessage: (...request: Parameters<typeof getMessage>) =>
        Effect.andThen(
          Effect.map(CurrentLane, (lane) => lanes.push(lane)),
          Effect.forkChild(
            Effect.promise((active) => {
              signal = active;
              return new Promise<never>(() => {});
            }),
            { startImmediately: true },
          ).pipe(Effect.andThen(getMessage(...request))),
        ),
    };
  },
}));
vi.mock("@otter/extension-mail/core/storage/mail-store", () => ({
  getMessageDetail: (_accountId: string, id: string) => Effect.sync(() => cached.get(id) ?? null),
  upsertMessageDetail: (_accountId: string, detail: MessageDetail) =>
    Effect.sync(() => cached.set(detail.id, detail)),
}));
vi.mock("@otter/extension-mail/core/sync/mail-sync", () => ({ forgetMessage }));

const ME = "me@gmail.test";
const detail = (id: string) => ({ id, bodyText: "Hi" }) as MessageDetail;

let timer: Awaited<ReturnType<typeof testClock>>;
beforeEach(async () => {
  timer = await testClock();
  signal = undefined;
  cached.clear();
  logged.length = 0;
  forgetMessage.mockReset().mockReturnValue(Effect.void);
  lanes.length = 0;
  provider.getMessage.mockReset();
  provider.currentMessageId.mockReset();
  provider.currentMessageId.mockImplementation((_accountId, id) => id);
  setTestHost({
    log: (_level: string, _scope: string, message: string, data: unknown) =>
      logged.push({ message, data }),
  } as unknown as Platform);
});

afterEach(async () => {
  await timer.close();
});

describe("opening a message", () => {
  it("answers everyone who asks while it's on its way with one request", async () => {
    let answer!: (detail: MessageDetail) => void;
    provider.getMessage.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const asked = [openMessage(ME, "m1"), openMessage(ME, "m1")];
    answer(detail("m1"));
    expect(await Promise.all(asked)).toEqual([detail("m1"), detail("m1")]);
    expect(provider.getMessage).toHaveBeenCalledTimes(1);

    expect(await openMessage(ME, "m1")).toEqual(detail("m1"));
    expect(provider.getMessage).toHaveBeenCalledTimes(1);
  });

  it("asks again once a failed request is over", async () => {
    provider.getMessage.mockRejectedValueOnce(new Error("offline"));
    await expect(openMessage(ME, "m2")).rejects.toThrow("offline");
    provider.getMessage.mockResolvedValueOnce(detail("m2"));
    expect(await openMessage(ME, "m2")).toEqual(detail("m2"));
  });

  it("gives up at its deadline, waiting its turn included, and logs no one's mail", async () => {
    provider.getMessage.mockImplementation((_accountId, _id, opened) => {
      opened?.mark("queued");
      return new Promise(() => {});
    });
    const opening = openMessage(ME, "m3").catch((error: unknown) => error);
    await timer.adjust(30_000);
    expect(await opening).toMatchObject({ _tag: "ProviderTimedOut" });
    expect(signal?.aborted).toBe(true);
    expect(JSON.stringify(logged)).not.toMatch(/me@gmail|m3/);
    expect(logged).toEqual([
      {
        message: "opening a message: timedOut",
        data: { provider: "gmail", ms: 30_000, steps: { queued: 0 } },
      },
    ]);
  });

  it("is null once the mailbox no longer has it and aborts any sibling work", async () => {
    provider.getMessage.mockImplementation(() => {
      return Promise.reject(new ProviderNotFound({ message: "gone" }));
    });
    expect(await openMessage(ME, "m4")).toBeNull();
    expect(signal?.aborted).toBe(true);
    expect(forgetMessage).toHaveBeenCalledWith(ME, "m4");
  });

  it("runs hover prefetches in the prefetch lane without opened priority and does not block an explicit open", async () => {
    let finishPrefetch!: (d: MessageDetail) => void;
    let finishOpen!: (d: MessageDetail) => void;
    provider.getMessage
      .mockImplementationOnce(
        () => new Promise<MessageDetail>((resolve) => (finishPrefetch = resolve)),
      )
      .mockImplementationOnce(
        () => new Promise<MessageDetail>((resolve) => (finishOpen = resolve)),
      );

    const prefetch1 = openMessage(ME, "m5", { prefetch: true });
    const prefetch2 = openMessage(ME, "m5", { prefetch: true });
    expect(lanes).toEqual(["prefetch"]);
    expect(provider.getMessage).toHaveBeenCalledTimes(1);
    expect(provider.getMessage).toHaveBeenNthCalledWith(1, ME, "m5");

    const explicit = openMessage(ME, "m5");
    expect(provider.getMessage).toHaveBeenCalledTimes(2);
    expect(provider.getMessage).toHaveBeenNthCalledWith(2, ME, "m5", {
      mark: expect.any(Function),
    });

    finishOpen(detail("m5"));
    expect(await explicit).toEqual(detail("m5"));

    finishPrefetch(detail("m5"));
    expect(await Promise.all([prefetch1, prefetch2])).toEqual([null, null]);
  });

  it("drops a late prefetch response so it cannot resurrect a message an explicit open confirmed deleted", async () => {
    let finishPrefetch!: (d: MessageDetail) => void;
    provider.getMessage
      .mockReturnValueOnce(new Promise((resolve) => (finishPrefetch = resolve)))
      .mockRejectedValueOnce(new ProviderNotFound({ message: "gone" }));
    const prefetch = openMessage(ME, "m-deleted", { prefetch: true });
    const explicit = openMessage(ME, "m-deleted");
    expect(await explicit).toBeNull();
    expect(forgetMessage).toHaveBeenCalledWith(ME, "m-deleted");

    finishPrefetch(detail("m-deleted"));
    expect(await prefetch).toBeNull();
    expect(cached.has("m-deleted")).toBe(false);
  });

  it("skips speculative hover prefetch on IMAP so clicks never stall behind a single-connection fetch", async () => {
    const prevKind = provider.kind;
    (provider as { kind: string }).kind = "imap";
    try {
      expect(await openMessage(ME, "m-imap", { prefetch: true })).toBeNull();
      expect(provider.getMessage).not.toHaveBeenCalled();
    } finally {
      (provider as { kind: string }).kind = prevKind;
    }
  });

  it("reuses an in-flight explicit open when a prefetch arrives for the same message", async () => {
    let finishOpen!: (d: MessageDetail) => void;
    provider.getMessage.mockReturnValueOnce(new Promise((resolve) => (finishOpen = resolve)));

    const explicit = openMessage(ME, "m6");
    const prefetch = openMessage(ME, "m6", { prefetch: true });
    expect(provider.getMessage).toHaveBeenCalledTimes(1);
    expect(lanes).toEqual([undefined]);

    finishOpen(detail("m6"));
    expect(await Promise.all([explicit, prefetch])).toEqual([detail("m6"), detail("m6")]);
  });

  it("resolves moved message IDs before cache lookup and in-flight deduplication", async () => {
    const preMoveId = "100:42:INBOX";
    const currentId = "200:7:Archive";
    provider.currentMessageId.mockImplementation((_accountId, id) =>
      id === preMoveId ? currentId : id,
    );

    cached.set(currentId, detail(currentId));
    expect(await openMessage(ME, preMoveId)).toEqual(detail(currentId));
    expect(provider.getMessage).not.toHaveBeenCalled();

    cached.clear();
    let answer!: (d: MessageDetail) => void;
    provider.getMessage.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const first = openMessage(ME, preMoveId);
    const second = openMessage(ME, currentId);
    answer(detail(currentId));
    expect(await Promise.all([first, second])).toEqual([detail(currentId), detail(currentId)]);
    expect(provider.getMessage).toHaveBeenCalledTimes(1);
    expect(provider.getMessage).toHaveBeenCalledWith(ME, currentId, expect.anything());
  });
});

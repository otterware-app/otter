import { IMAP_CAPABILITIES } from "@otter/contracts";
import type { MailAccount } from "@otter/extension-mail/client/types";
import { describe, expect, it, vi } from "vite-plus/test";

import { planInboxNavigation, planThreadNavigation } from "../frame/navigation-plan.ts";
import {
  createNotificationTapController,
  parseLocalMail,
  parsePushMail,
  type NotificationTapDeps,
  type NotificationThreadTarget,
} from "./notification-tap.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const accounts: MailAccount[] = [
  { id: "alice@gmail.test", email: "alice@gmail.test", name: "Alice", provider: "gmail" },
  {
    id: "work@imap.test",
    email: "work@imap.test",
    name: "Work",
    provider: "imap",
    capabilities: IMAP_CAPABILITIES,
    sendAs: ["billing@imap.test"],
    aliasMailboxes: [{ address: "billing@imap.test", name: "Billing" }],
  },
  {
    id: "signedout@outlook.test",
    email: "signedout@outlook.test",
    name: "Signed Out",
    provider: "outlook",
    signedOut: true,
  },
];

function makeHarness(overrides: Partial<NotificationTapDeps> = {}) {
  const opened: NotificationThreadTarget[] = [];
  const places: Array<{ account: string; label: string }> = [];
  const invalidated: Array<{ accountId: string; threadId: string }> = [];
  const cleared = vi.fn();
  const openedInbox = vi.fn();
  const onAccountsLoaded = vi.fn();
  const onError = vi.fn();
  const listAccounts = vi.fn(async () => accounts);
  const getMessage = vi.fn(async (_accountId: string, messageId: string) => ({
    threadId: `thread-for-${messageId}`,
  }));

  const controller = createNotificationTapController({
    userId: "user-1",
    listAccounts,
    getMessage,
    onAccountsLoaded,
    clearLastResponse: cleared,
    setPlace: (account, label) => places.push({ account, label }),
    invalidateThread: (accountId, threadId) => invalidated.push({ accountId, threadId }),
    openThread: (target) => opened.push(target),
    openInbox: openedInbox,
    onError,
    ...overrides,
  });

  return {
    controller,
    opened,
    places,
    invalidated,
    cleared,
    openedInbox,
    onAccountsLoaded,
    onError,
    listAccounts,
    getMessage,
  };
}

describe("parsePushMail", () => {
  it("extracts enriched thread, message, and mailbox alias", () => {
    expect(
      parsePushMail({
        data: {
          otter: { version: 2, userId: "u1", email: "Alice@Gmail.test", messageId: "m-raw" },
          mailbox: "Billing@Imap.test",
          thread: "t1",
          message: "m1",
        },
      }),
    ).toEqual({
      userId: "u1",
      email: "alice@gmail.test",
      alias: "billing@imap.test",
      thread: "t1",
      message: "m1",
      enriched: true,
    });
  });

  it("falls back to metadata.messageId when NSE fallback leaves data.message absent", () => {
    expect(
      parsePushMail({
        payload: {
          otter: {
            version: 2,
            userId: "u1",
            email: "alice@gmail.test",
            provider: "gmail",
            messageId: "190abc",
          },
        },
      }),
    ).toEqual({
      userId: "u1",
      email: "alice@gmail.test",
      alias: undefined,
      thread: undefined,
      message: "190abc",
      enriched: false,
    });
  });

  it("composes IMAP uidValidity:uid:folder from raw APNs metadata fallback", () => {
    expect(
      parsePushMail({
        payload: {
          otter: {
            version: 2,
            userId: "u1",
            email: "work@imap.test",
            provider: "imap",
            messageId: "42",
            uidValidity: 9001,
            folder: "INBOX",
          },
        },
      }),
    ).toEqual({
      userId: "u1",
      email: "work@imap.test",
      alias: undefined,
      thread: undefined,
      message: "9001:42:INBOX",
      enriched: false,
    });

    // Without uidValidity/folder, do not pass a raw UID that IMAP cannot parse.
    expect(
      parsePushMail({
        payload: {
          otter: {
            version: 2,
            userId: "u1",
            email: "work@imap.test",
            provider: "imap",
            messageId: "42",
          },
        },
      })?.message,
    ).toBeUndefined();
  });

  it("parses local notification payloads", () => {
    expect(
      parseLocalMail({
        open: { accountId: "work@imap.test", messageId: "1:2:INBOX", mailbox: "Billing@Imap.test" },
      }),
    ).toEqual({
      accountId: "work@imap.test",
      messageId: "1:2:INBOX",
      alias: "billing@imap.test",
    });
  });
});

describe("navigation stack planning", () => {
  it("navigates from inbox and replaces an active thread or open screen", () => {
    expect(planThreadNavigation([{ name: "index" }])).toEqual({
      popCount: 0,
      method: "navigate",
    });
    expect(planThreadNavigation([{ name: "index" }, { name: "thread" }])).toEqual({
      popCount: 0,
      method: "replace",
    });
    expect(planThreadNavigation([{ name: "index" }, { name: "open" }])).toEqual({
      popCount: 0,
      method: "replace",
    });
  });

  it("pops modals and chooses replace when a thread is underneath", () => {
    expect(
      planThreadNavigation([{ name: "index" }, { name: "thread" }, { name: "compose" }]),
    ).toEqual({
      popCount: 1,
      method: "replace",
    });
    expect(
      planThreadNavigation([{ name: "index" }, { name: "search" }, { name: "settings" }]),
    ).toEqual({
      popCount: 2,
      method: "navigate",
    });
  });

  it("pops back to index for legacy inbox-only notifications", () => {
    expect(
      planInboxNavigation([{ name: "index" }, { name: "thread" }, { name: "compose" }]),
    ).toEqual({ popCount: 2 });
    expect(planInboxNavigation([{ name: "index" }])).toEqual({ popCount: 0 });
  });
});

describe("createNotificationTapController", () => {
  it("replaces a pending conversation A immediately when tap B starts resolving", async () => {
    const lookupA = deferred<{ threadId: string } | null>();
    const lookupB = deferred<{ threadId: string } | null>();
    const h = makeHarness({
      getMessage: vi.fn(async (_accountId, messageId) =>
        messageId === "mA" ? lookupA.promise : lookupB.promise,
      ),
    });

    const tapA = h.controller.handle({
      id: "notif-A",
      isDefaultAction: true,
      push: {
        userId: "user-1",
        email: "alice@gmail.test",
        message: "mA",
        enriched: false,
      },
      local: null,
    });
    await vi.waitFor(() => expect(h.opened).toHaveLength(1));
    expect(h.opened[0]).toMatchObject({
      account: "alice@gmail.test",
      message: "mA",
      tap: "1",
    });
    expect(h.opened[0]?.thread).toBeUndefined();

    // While A is still pending, user taps B (with known thread).
    const tapB = h.controller.handle({
      id: "notif-B",
      isDefaultAction: true,
      push: {
        userId: "user-1",
        email: "alice@gmail.test",
        thread: "tB",
        message: "mB",
        enriched: true,
      },
      local: null,
    });
    await tapB;
    expect(h.opened.at(-1)).toMatchObject({
      account: "alice@gmail.test",
      thread: "tB",
      message: "mB",
      tap: "2",
    });

    // Stale A resolves late and must NOT overwrite B.
    lookupA.resolve({ threadId: "tA" });
    expect(await tapA).toBe(false);
    expect(h.opened.at(-1)).toMatchObject({ thread: "tB", tap: "2" });
  });

  it("enforces latest-intent-wins when rapid taps B then C complete out of order", async () => {
    const listB = deferred<MailAccount[]>();
    const listC = deferred<MailAccount[]>();
    const msgB = deferred<{ threadId: string } | null>();
    const msgC = deferred<{ threadId: string } | null>();
    let listCalls = 0;

    const h = makeHarness({
      listAccounts: vi.fn(() => (++listCalls === 1 ? listB.promise : listC.promise)),
      getMessage: vi.fn((_acct, messageId) => (messageId === "mB" ? msgB.promise : msgC.promise)),
    });

    const tapB = h.controller.handle({
      id: "notif-B",
      isDefaultAction: true,
      push: { userId: "user-1", email: "alice@gmail.test", message: "mB", enriched: false },
      local: null,
    });
    const tapC = h.controller.handle({
      id: "notif-C",
      isDefaultAction: true,
      push: { userId: "user-1", email: "work@imap.test", message: "mC", enriched: false },
      local: null,
    });

    // C resolves completely before B even finishes listAccounts.
    listC.resolve(accounts);
    await vi.waitFor(() => expect(h.opened).toHaveLength(1));
    expect(h.opened[0]).toMatchObject({ account: "work@imap.test", message: "mC", tap: "2" });

    msgC.resolve({ threadId: "tC" });
    expect(await tapC).toBe(true);
    expect(h.opened).toHaveLength(2);
    expect(h.opened[1]).toMatchObject({
      account: "work@imap.test",
      thread: "tC",
      message: "mC",
      tap: "2",
    });

    // Now stale B completes both listAccounts and getMessage: must be completely ignored.
    listB.resolve(accounts);
    msgB.resolve({ threadId: "tB" });
    expect(await tapB).toBe(false);
    expect(h.opened).toHaveLength(2);
    expect(h.places).toEqual([{ account: "work@imap.test", label: "INBOX" }]);
    expect(h.invalidated).toEqual([{ accountId: "work@imap.test", threadId: "tC" }]);
  });

  it("enforces latest-intent-wins when B and C both await getMessage and B resolves after C", async () => {
    const msgB = deferred<{ threadId: string } | null>();
    const msgC = deferred<{ threadId: string } | null>();
    const h = makeHarness({
      getMessage: vi.fn((_acct, messageId) => (messageId === "mB" ? msgB.promise : msgC.promise)),
    });

    const tapB = h.controller.handle({
      id: "notif-B",
      isDefaultAction: true,
      push: { userId: "user-1", email: "alice@gmail.test", message: "mB", enriched: false },
      local: null,
    });
    await vi.waitFor(() => expect(h.opened).toHaveLength(1));

    const tapC = h.controller.handle({
      id: "notif-C",
      isDefaultAction: true,
      push: { userId: "user-1", email: "alice@gmail.test", message: "mC", enriched: false },
      local: null,
    });
    await vi.waitFor(() => expect(h.opened).toHaveLength(2));
    expect(h.opened[1]).toMatchObject({ message: "mC", tap: "2" });

    msgC.resolve({ threadId: "tC" });
    expect(await tapC).toBe(true);
    expect(h.opened.at(-1)).toMatchObject({ thread: "tC", message: "mC", tap: "2" });

    msgB.resolve({ threadId: "tB" });
    expect(await tapB).toBe(false);
    expect(h.opened.at(-1)).toMatchObject({ thread: "tC", message: "mC", tap: "2" });
  });

  it("does not permanently latch a failed tap so re-tapping retries and succeeds", async () => {
    let attempt = 0;
    const h = makeHarness({
      getMessage: vi.fn(async () => {
        attempt += 1;
        if (attempt === 1) throw new Error("Network down");
        return { threadId: "t-recovered" };
      }),
    });

    const input = {
      id: "notif-retry",
      isDefaultAction: true,
      fromInitial: true,
      push: { userId: "user-1", email: "alice@gmail.test", message: "m1", enriched: false },
      local: null,
    };

    expect(await h.controller.handle(input)).toBe(false);
    expect(h.opened.at(-1)).toMatchObject({
      account: "alice@gmail.test",
      message: "m1",
      error: "failed",
      errorMessage: "Network down",
    });

    // Re-tapping the same notification identifier succeeds now.
    expect(await h.controller.handle({ ...input, fromInitial: false })).toBe(true);
    expect(h.opened.at(-1)).toMatchObject({
      account: "alice@gmail.test",
      thread: "t-recovered",
      message: "m1",
    });
  });

  it("clears the last response immediately before awaits and aborts cleanly on dispose", async () => {
    const pending = deferred<MailAccount[]>();
    const h = makeHarness({
      listAccounts: vi.fn(() => pending.promise),
    });

    const tap = h.controller.handle({
      id: "notif-cold",
      isDefaultAction: true,
      fromInitial: true,
      push: {
        userId: "user-1",
        email: "alice@gmail.test",
        thread: "t1",
        message: "m1",
        enriched: true,
      },
      local: null,
    });

    expect(h.cleared).toHaveBeenCalledTimes(1);
    h.controller.dispose();
    pending.resolve(accounts);

    expect(await tap).toBe(false);
    expect(h.opened).toEqual([]);
  });

  it("suppresses a single cold-start duplicate delivery for the same notification", async () => {
    const h = makeHarness();
    const push = {
      userId: "user-1",
      email: "alice@gmail.test",
      thread: "t1",
      message: "m1",
      enriched: true,
    };

    expect(
      await h.controller.handle({
        id: "cold-1",
        isDefaultAction: true,
        fromInitial: true,
        push,
        local: null,
      }),
    ).toBe(true);
    expect(
      await h.controller.handle({
        id: "cold-1",
        isDefaultAction: true,
        fromInitial: false,
        push,
        local: null,
      }),
    ).toBe(false);
    expect(h.opened).toHaveLength(1);
  });

  it("surfaces missing account, signed-out account, and deleted message honestly", async () => {
    const h = makeHarness({
      getMessage: vi.fn(async () => null),
    });

    expect(
      await h.controller.handle({
        id: "missing",
        isDefaultAction: true,
        push: {
          userId: "user-1",
          email: "gone@gmail.test",
          thread: "t-gone",
          message: "m-gone",
          enriched: true,
        },
        local: null,
      }),
    ).toBe(false);
    expect(h.opened.at(-1)).toMatchObject({ error: "missing-account" });

    expect(
      await h.controller.handle({
        id: "signed-out",
        isDefaultAction: true,
        push: {
          userId: "user-1",
          email: "signedout@outlook.test",
          thread: "t-so",
          message: "m-so",
          enriched: true,
        },
        local: null,
      }),
    ).toBe(false);
    expect(h.opened.at(-1)).toMatchObject({
      account: "signedout@outlook.test",
      error: "signed-out",
    });

    expect(
      await h.controller.handle({
        id: "deleted",
        isDefaultAction: true,
        push: {
          userId: "user-1",
          email: "alice@gmail.test",
          message: "m-deleted",
          enriched: false,
        },
        local: null,
      }),
    ).toBe(false);
    expect(h.opened.at(-1)).toMatchObject({
      account: "alice@gmail.test",
      message: "m-deleted",
      error: "unavailable",
    });
  });

  it("handles cross-account alias navigation and same-thread new replies", async () => {
    const h = makeHarness();

    // Cross-account tap targeting alias mailbox on work@imap.test.
    expect(
      await h.controller.handle({
        id: "alias-tap",
        isDefaultAction: true,
        push: {
          userId: "user-1",
          email: "work@imap.test",
          alias: "billing@imap.test",
          message: "1:9:INBOX",
          enriched: true,
        },
        local: null,
      }),
    ).toBe(true);
    expect(h.places.at(-1)).toEqual({ account: "billing@imap.test", label: "INBOX" });
    expect(h.invalidated.at(-1)).toEqual({
      accountId: "work@imap.test",
      threadId: "thread-for-1:9:INBOX",
    });
    expect(h.opened.at(-1)).toMatchObject({
      account: "billing@imap.test",
      thread: "thread-for-1:9:INBOX",
      message: "1:9:INBOX",
    });

    // Same-thread new reply on alice@gmail.test: invalidates and bumps tap token.
    expect(
      await h.controller.handle({
        id: "reply-1",
        isDefaultAction: true,
        push: {
          userId: "user-1",
          email: "alice@gmail.test",
          thread: "t-same",
          message: "m1",
          enriched: true,
        },
        local: null,
      }),
    ).toBe(true);
    expect(
      await h.controller.handle({
        id: "reply-2",
        isDefaultAction: true,
        push: {
          userId: "user-1",
          email: "alice@gmail.test",
          thread: "t-same",
          message: "m2",
          enriched: true,
        },
        local: null,
      }),
    ).toBe(true);

    const lastTwo = h.opened.slice(-2);
    expect(lastTwo[0]).toMatchObject({ thread: "t-same", message: "m1", tap: "2" });
    expect(lastTwo[1]).toMatchObject({ thread: "t-same", message: "m2", tap: "3" });
    expect(h.invalidated.slice(-2)).toEqual([
      { accountId: "alice@gmail.test", threadId: "t-same" },
      { accountId: "alice@gmail.test", threadId: "t-same" },
    ]);
  });

  it("ignores non-default actions and notifications for another Otter user", async () => {
    const h = makeHarness();

    expect(
      await h.controller.handle({
        id: "other-action",
        isDefaultAction: false,
        push: {
          userId: "user-1",
          email: "alice@gmail.test",
          thread: "t1",
          message: "m1",
          enriched: true,
        },
        local: null,
      }),
    ).toBe(false);

    expect(
      await h.controller.handle({
        id: "other-user",
        isDefaultAction: true,
        push: {
          userId: "user-2",
          email: "alice@gmail.test",
          thread: "t1",
          message: "m1",
          enriched: true,
        },
        local: null,
      }),
    ).toBe(false);

    expect(h.cleared).not.toHaveBeenCalled();
    expect(h.opened).toEqual([]);
  });

  it("surfaces missing-mailbox notice when no mailboxes remain instead of navigating to protected /thread", async () => {
    const onNoMailboxes = vi.fn();
    const h = makeHarness({
      listAccounts: vi.fn(async () => []),
      onNoMailboxes,
    });

    expect(
      await h.controller.handle({
        id: "no-accounts",
        isDefaultAction: true,
        push: {
          userId: "user-1",
          email: "removed@gmail.test",
          thread: "t1",
          message: "m1",
          enriched: true,
        },
        local: null,
      }),
    ).toBe(false);

    expect(onNoMailboxes).toHaveBeenCalledTimes(1);
    expect(h.opened).toEqual([]);
  });

  it("retries failed lookup through the generation-guarded tap controller and sets fullThread after message lookup", async () => {
    let listAttempts = 0;
    const h = makeHarness({
      listAccounts: vi.fn(async () => {
        listAttempts += 1;
        if (listAttempts === 1) throw new Error("Temporary DB lock");
        return accounts;
      }),
      getMessage: vi.fn(async () => ({ threadId: "t-resolved" })),
    });

    expect(
      await h.controller.handle({
        id: "retry-1",
        isDefaultAction: true,
        push: {
          userId: "user-1",
          email: "alice@gmail.test",
          message: "m-only",
          enriched: false,
        },
        local: null,
      }),
    ).toBe(false);
    expect(h.opened.at(-1)).toMatchObject({ error: "failed", tap: "1" });

    expect(await h.controller.retry()).toBe(true);
    expect(h.opened.at(-1)).toMatchObject({
      account: "alice@gmail.test",
      thread: "t-resolved",
      message: "m-only",
      fullThread: true,
      tap: "2",
    });
  });

  it("ignores a delayed cold-start duplicate of A even after tap B runs", async () => {
    const h = makeHarness();
    const inputA = {
      id: "cold-A",
      isDefaultAction: true,
      push: {
        userId: "user-1",
        email: "alice@gmail.test",
        thread: "tA",
        message: "mA",
        enriched: true,
      },
      local: null,
    };
    expect(await h.controller.handle({ ...inputA, fromInitial: true })).toBe(true);
    expect(
      await h.controller.handle({
        id: "tap-B",
        isDefaultAction: true,
        push: {
          userId: "user-1",
          email: "alice@gmail.test",
          thread: "tB",
          message: "mB",
          enriched: true,
        },
        local: null,
      }),
    ).toBe(true);
    expect(await h.controller.handle({ ...inputA, fromInitial: false })).toBe(false);
    expect(h.opened.at(-1)).toMatchObject({ thread: "tB", message: "mB" });
  });

  it("ignores a delayed cold-start duplicate of A even when A was superseded while pending", async () => {
    const lookupA = deferred<{ threadId: string } | null>();
    const h = makeHarness({
      getMessage: vi.fn(() => lookupA.promise),
    });
    const inputA = {
      id: "cold-pending-A",
      isDefaultAction: true,
      push: {
        userId: "user-1",
        email: "alice@gmail.test",
        message: "mA",
        enriched: false,
      },
      local: null,
    };

    const pendingA = h.controller.handle({ ...inputA, fromInitial: true });
    await vi.waitFor(() => expect(h.opened).toHaveLength(1));

    expect(
      await h.controller.handle({
        id: "tap-B",
        isDefaultAction: true,
        push: {
          userId: "user-1",
          email: "alice@gmail.test",
          thread: "tB",
          message: "mB",
          enriched: true,
        },
        local: null,
      }),
    ).toBe(true);

    lookupA.resolve({ threadId: "tA" });
    expect(await pendingA).toBe(false);

    // Delayed listener delivery of cold-start A must still be ignored.
    expect(await h.controller.handle({ ...inputA, fromInitial: false })).toBe(false);
    expect(h.opened.at(-1)).toMatchObject({ thread: "tB", message: "mB" });
  });

  it("ignores a delayed cold-start duplicate of A even when A failed before tap B", async () => {
    let attempts = 0;
    const h = makeHarness({
      getMessage: vi.fn(async (_acct, messageId) => {
        attempts += 1;
        if (messageId === "mA" && attempts === 1) throw new Error("Offline");
        return { threadId: "tA" };
      }),
    });
    const inputA = {
      id: "cold-failed-A",
      isDefaultAction: true,
      push: {
        userId: "user-1",
        email: "alice@gmail.test",
        message: "mA",
        enriched: false,
      },
      local: null,
    };

    expect(await h.controller.handle({ ...inputA, fromInitial: true })).toBe(false);
    expect(h.opened.at(-1)).toMatchObject({ error: "failed" });

    expect(
      await h.controller.handle({
        id: "tap-B",
        isDefaultAction: true,
        push: {
          userId: "user-1",
          email: "alice@gmail.test",
          thread: "tB",
          message: "mB",
          enriched: true,
        },
        local: null,
      }),
    ).toBe(true);

    // Delayed listener duplicate of failed cold-start A must NOT override B.
    expect(await h.controller.handle({ ...inputA, fromInitial: false })).toBe(false);
    expect(h.opened.at(-1)).toMatchObject({ thread: "tB", message: "mB" });
  });

  it("preserves cold-start deduplication across explicit Try again retries", async () => {
    let attempts = 0;
    const h = makeHarness({
      getMessage: vi.fn(async (_acct, messageId) => {
        attempts += 1;
        if (messageId === "mA" && attempts === 1) throw new Error("Offline");
        return { threadId: "tA" };
      }),
    });
    const inputA = {
      id: "cold-retried-A",
      isDefaultAction: true,
      push: {
        userId: "user-1",
        email: "alice@gmail.test",
        message: "mA",
        enriched: false,
      },
      local: null,
    };

    expect(await h.controller.handle({ ...inputA, fromInitial: true })).toBe(false);
    expect(h.opened.at(-1)).toMatchObject({ error: "failed" });

    // User taps "Try again" and cold-start tap A succeeds.
    expect(await h.controller.retry()).toBe(true);
    expect(h.opened.at(-1)).toMatchObject({ thread: "tA", message: "mA" });

    // User later taps notification B.
    expect(
      await h.controller.handle({
        id: "tap-B",
        isDefaultAction: true,
        push: {
          userId: "user-1",
          email: "alice@gmail.test",
          thread: "tB",
          message: "mB",
          enriched: true,
        },
        local: null,
      }),
    ).toBe(true);
    expect(h.opened.at(-1)).toMatchObject({ thread: "tB", message: "mB" });

    // Delayed listener duplicate of cold-start A must still be ignored.
    expect(await h.controller.handle({ ...inputA, fromInitial: false })).toBe(false);
    expect(h.opened.at(-1)).toMatchObject({ thread: "tB", message: "mB" });
  });
});

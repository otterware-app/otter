import { CurrentLane } from "@otter/runtime/connections/requests";
import * as Effect from "effect/Effect";
import { stopMailActivity } from "../../activity.ts";
import { gate, answering } from "@otter/runtime/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { resetImapConnection } from "./index.ts";
import { foldersOf } from "./folders.ts";
import { ImapError, type ScopedImapClient as ImapClient } from "../../protocols/imap/client.ts";
import { setPlatform, type Platform } from "@otter/runtime/platform";
import { closeImap, closeImapConnections, suspendImap, tier, useImapClient } from "./connection.ts";

const clients: { isOpen: boolean; close: () => void }[] = [];
let nextConnect:
  | (() => Promise<{
      isOpen: boolean;
      close: () => void;
      enable: () => Promise<void>;
      logout: () => Promise<void>;
    }>)
  | null = null;

const runCommand = <A>(
  id: string,
  command: (client: ImapClient) => Promise<A>,
  options?: Parameters<typeof useImapClient>[2],
) =>
  Effect.runPromise(
    useImapClient(id, answering(command), options).pipe(
      Effect.provideService(CurrentLane, tier().get()),
    ),
  );

vi.mock("../../protocols/imap/client.ts", async (actual) => ({
  ...(await actual<object>()),
  openImap: () =>
    Effect.acquireRelease(
      Effect.gen(function* () {
        if (nextConnect) {
          const hook = nextConnect;
          nextConnect = null;
          const client = yield* Effect.promise(hook);
          return { ...client, enable: answering(client.enable), logout: answering(client.logout) };
        }
        const client = {
          isOpen: true,
          supportsNamespaces: false,
          enable: () => Effect.void,
          logout: () => Effect.sync(() => client.close()),
          close: () => void (client.isOpen = false),
        };
        clients.push(client);
        return client;
      }),
      (client) => Effect.sync(() => client.close()),
    ),
}));
vi.mock("@otter/runtime/connections/account-store", async (actual) => ({
  ...(await actual<object>()),
  getAccount: async () => ({
    email: "me@example.test",
    imap: { username: "me", imap: { host: "imap.example.test" }, smtp: {} },
  }),
}));
vi.mock("@otter/runtime/connections/imap-passwords", () => ({
  hasImapPassword: () => true,
  getImapPassword: () => "password",
  setAsideImapPassword: () => {},
}));

const ME = "imap:me@example.test";
let resume: () => void;
const unsubscribe = vi.fn();

beforeEach(() => {
  unsubscribe.mockClear();
  clients.length = 0;
  nextConnect = null;
  setPlatform({
    asyncContext: () => ({
      run: (_value: unknown, fn: () => unknown) => fn(),
      get: () => undefined,
    }),
    onResume: (listener: () => void) => {
      resume = listener;
      return unsubscribe;
    },
  } as unknown as Platform);
});

afterEach(() => Effect.runPromise(closeImap(ME)));

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("an IMAP account's command connection", () => {
  it("closes a connection that finished opening after the account was removed", async () => {
    const opened = gate();
    const started = gate();
    const close = vi.fn();
    nextConnect = async () => {
      started.resolve();
      await opened.promise;
      return { isOpen: true, close, logout: async () => {}, enable: async () => {} };
    };
    const command = vi.fn(async () => {});
    const result = runCommand(ME, command);
    await started.promise;
    Effect.runPromise(closeImap(ME));
    opened.resolve();
    await expect(result).rejects.toThrow();
    expect(command).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });

  it("drops a queued background read without aborting the current write", async () => {
    const started = gate(),
      release = gate();
    const writing = runCommand(ME, async () => {
      started.resolve();
      await release.promise;
    });
    await started.promise;
    const lane = vi.spyOn(tier(), "get").mockReturnValue("sync");
    const read = vi.fn(async () => {});
    const waiting = runCommand(ME, read);
    lane.mockRestore();
    const rejected = expect(waiting).rejects.toThrow();
    await stopMailActivity(ME);
    suspendImap(ME);
    await rejected;
    expect(clients[0]!.isOpen).toBe(true);
    release.resolve();
    await writing;
    expect(read).not.toHaveBeenCalled();
    expect(clients[0]!.isOpen).toBe(false);
  });

  it("retires the socket after an accepted write and releases its resume listener", async () => {
    const started = gate(),
      release = gate();
    const writing = runCommand(ME, async () => {
      started.resolve();
      await release.promise;
      return "committed";
    });
    await started.promise;
    suspendImap(ME);
    expect(clients[0]!.isOpen).toBe(true);
    release.resolve();
    await expect(writing).resolves.toBe("committed");
    expect(clients[0]!.isOpen).toBe(false);
    expect(unsubscribe).toHaveBeenCalledOnce();
    await runCommand(ME, async () => {});
    expect(clients[1]!.isOpen).toBe(true);
    suspendImap(ME);
    expect(clients[1]!.isOpen).toBe(false);
    expect(unsubscribe).toHaveBeenCalledTimes(2);
  });

  it("stops queued commands and releases the host when the backend closes", async () => {
    const next = vi.fn(async () => {});
    let finish!: () => void;
    const reading = runCommand(ME, async () => new Promise<void>((done) => (finish = done)));
    await settle();
    const waiting = runCommand(ME, next);
    const rejected = expect(waiting).rejects.toThrow();
    closeImapConnections();
    await rejected;
    finish();
    await reading;
    expect(next).not.toHaveBeenCalled();
    expect(clients[0]!.isOpen).toBe(false);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    await runCommand(ME, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(clients).toHaveLength(2);
  });

  it("drains the active command before a mailbox reset can clear local state", async () => {
    const started = gate(),
      release = gate();
    const order: string[] = [];
    const command = runCommand(ME, async () => {
      started.resolve();
      await release.promise;
      order.push("last cache update");
    });
    await started.promise;
    const clearing = Effect.runPromise(closeImap(ME)).then(() => order.push("reset"));
    await settle();
    expect(order).toEqual([]);
    release.resolve();
    await Promise.all([command, clearing]);
    expect(order).toEqual(["last cache update", "reset"]);
  });

  it("leaves a replacement host's folder list alone when an old connection finishes closing", async () => {
    const started = gate(),
      release = gate();
    const command = runCommand(ME, async () => {
      started.resolve();
      await release.promise;
    });
    await started.promise;
    const clearing = Effect.runPromise(resetImapConnection(ME));
    setPlatform({} as Platform);
    const list = vi.fn(() => Effect.succeed([]));
    const client = { list, has: () => false } as unknown as ImapClient;
    const current = await Effect.runPromise(foldersOf(ME, client));
    release.resolve();
    await expect(command).rejects.toThrow();
    await expect(clearing).rejects.toThrow();
    expect(await Effect.runPromise(foldersOf(ME, client))).toBe(current);
    expect(list).toHaveBeenCalledOnce();
  });

  it("puts what the user opened first, when nothing tells sync from the user", async () => {
    const order: string[] = [];
    let finishFirst!: () => void;
    const first = runCommand(ME, () => new Promise<void>((done) => (finishFirst = done)));
    await settle();
    const queued = ["sync 1", "sync 2"].map((name) =>
      runCommand(ME, async () => void order.push(name)),
    );
    const opened = runCommand(ME, async () => void order.push("opened"), {
      opened: { signal: new AbortController().signal, mark: () => {} },
    });
    finishFirst();
    await Promise.all([first, opened, ...queued]);
    expect(order).toEqual(["opened", "sync 1", "sync 2"]);
  });

  it("queues prefetch-lane reads behind opened, user, and sync work", async () => {
    let current: ReturnType<ReturnType<typeof tier>["get"]>;
    const origRun = tier().run;
    const origGet = tier().get;
    tier().run = (value, fn) => {
      const prev = current;
      current = value;
      try {
        return fn();
      } finally {
        current = prev;
      }
    };
    tier().get = () => current;
    try {
      const order: string[] = [];
      let finishFirst!: () => void;
      const first = runCommand(ME, () => new Promise<void>((done) => (finishFirst = done)));
      await settle();

      const prefetch = tier().run("prefetch", () =>
        runCommand(ME, async () => void order.push("prefetch")),
      );
      const sync = tier().run("sync", () => runCommand(ME, async () => void order.push("sync")));
      const user = runCommand(ME, async () => void order.push("user"));
      const opened = runCommand(ME, async () => void order.push("opened"), {
        opened: { signal: new AbortController().signal, mark: () => {} },
      });

      finishFirst();
      await Promise.all([first, prefetch, sync, user, opened]);
      expect(order).toEqual(["opened", "user", "sync", "prefetch"]);
    } finally {
      tier().run = origRun;
      tier().get = origGet;
    }
  });

  it("reopens a dropped reused connection once, but never repeats APPEND", async () => {
    await runCommand(ME, async () => {});
    const lost = new ImapError("Disconnected", "network");
    const read = vi.fn(async () => {
      throw lost;
    });
    await expect(runCommand(ME, read)).rejects.toBe(lost);
    expect(read).toHaveBeenCalledTimes(2);
    expect(clients).toHaveLength(2);
    const append = vi.fn(async () => {
      throw lost;
    });
    await expect(runCommand(ME, append, { retry: false })).rejects.toBe(lost);
    expect(append).toHaveBeenCalledOnce();
    expect(clients).toHaveLength(2);
  });

  it("starts over on a new connection once the app comes back", async () => {
    await runCommand(ME, async () => {});
    expect(clients).toHaveLength(1);
    resume();
    expect(clients[0]!.isOpen).toBe(false);
    await runCommand(ME, async () => {});
    expect(clients).toHaveLength(2);
    expect(clients[1]!.isOpen).toBe(true);
  });

  it("gives up on an opened message whose deadline passed while it waited", async () => {
    let finishFirst!: () => void;
    const first = runCommand(ME, () => new Promise<void>((done) => (finishFirst = done)));
    await settle();
    const deadline = new AbortController();
    const read = vi.fn(async () => {});
    const opened = runCommand(ME, read, { opened: { signal: deadline.signal, mark: () => {} } });
    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(opened).rejects.toThrow("timed out");
    finishFirst();
    await first;
    expect(read).not.toHaveBeenCalled();
  });

  it("closes a stalled socket on abort so a retry does not queue behind the expired read", async () => {
    const deadline = new AbortController();
    const first = runCommand(
      ME,
      (client) =>
        new Promise<void>((_resolve, reject) => {
          const origClose = client.close.bind(client);
          client.close = () => {
            origClose();
            reject(new Error("socket closed"));
          };
        }),
      { opened: { signal: deadline.signal, mark: () => {} } },
    );
    await settle();
    expect(clients).toHaveLength(1);
    expect(clients[0]!.isOpen).toBe(true);

    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(first).rejects.toThrow("timed out");
    expect(clients[0]!.isOpen).toBe(false);

    // Retry immediately acquires the connection on a fresh socket without waiting.
    const retryResult = await runCommand(ME, async () => "ok", {
      opened: { signal: new AbortController().signal, mark: () => {} },
    });
    expect(retryResult).toBe("ok");
    expect(clients).toHaveLength(2);
    expect(clients[1]!.isOpen).toBe(true);
  });

  it("interrupts setup and closes the socket immediately when enable stalls", async () => {
    const connected = vi.fn();
    const enabling = vi.fn();
    nextConnect = async () => {
      connected();
      const client = {
        isOpen: true,
        enable: () => {
          enabling();
          return new Promise<void>(() => {});
        },
        logout: async () => client.close(),
        close: () => void (client.isOpen = false),
      };
      clients.push(client);
      return client;
    };

    const deadline = new AbortController();
    const opening = runCommand(ME, async () => "never", {
      opened: { signal: deadline.signal, mark: () => {} },
    });
    await settle();
    expect(connected).toHaveBeenCalledOnce();
    expect(enabling).toHaveBeenCalledOnce();
    expect(clients).toHaveLength(1);
    expect(clients[0]!.isOpen).toBe(true);

    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(opening).rejects.toThrow("timed out");
    expect(clients[0]!.isOpen).toBe(false);
  });

  it("keeps a handed-off connection open when an opened read's deadline aborts after resolving", async () => {
    const deadline = new AbortController();
    let finishFirstRead!: () => void;
    const firstRead = runCommand(
      ME,
      async (client) => {
        await new Promise<void>((resolve) => (finishFirstRead = resolve));
        return client;
      },
      { opened: { signal: deadline.signal, mark: () => {} } },
    );
    await settle();
    expect(clients).toHaveLength(1);

    // Queue a non-retryable operation (e.g. APPEND) behind the opened read on the fresh connection.
    let secondStarted!: () => void;
    const secondReady = new Promise<void>((resolve) => (secondStarted = resolve));
    let finishSecond!: () => void;
    const secondOp = runCommand(
      ME,
      async (client) => {
        secondStarted();
        await new Promise<void>((resolve) => (finishSecond = resolve));
        expect(client.isOpen).toBe(true);
        return "appended";
      },
      { retry: false },
    );

    finishFirstRead();
    await firstRead;
    // Simulates openMessage's finally aborting the deadline right after the read resolves.
    deadline.abort(new DOMException("The request was cancelled.", "AbortError"));
    await secondReady;
    expect(clients).toHaveLength(1);
    expect(clients[0]!.isOpen).toBe(true);

    finishSecond();
    expect(await secondOp).toBe("appended");
    expect(clients).toHaveLength(1);
    expect(clients[0]!.isOpen).toBe(true);
  });
});

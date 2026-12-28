import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as ErrorReporter from "effect/ErrorReporter";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import {
  AccountChanged,
  BackendStopped,
  ExtensionUnavailable,
  ProviderOffline,
  ProviderRateLimited,
  ProviderSignedOut,
  SendUncertain,
} from "@otter/contracts/failures";
import { Backend } from "@otter/contracts/rpc/groups";
import { openClient, type Port } from "@otter/contracts/rpc/transport";
import { bindAccountEvents } from "./account-copy.ts";
import { logger } from "./logger.ts";
import { operationRegistry } from "./operations.ts";
import { serveBackend } from "./rpc.ts";
import { gate } from "./testing.ts";

vi.mock("./logger.ts", () => ({ logger: { info: vi.fn(), failure: vi.fn() } }));

function client(port: Port, scope: Scope.Scope) {
  return openClient(
    Backend,
    (request, respond) =>
      port(structuredClone(request), (response) => respond(structuredClone(response))),
    scope,
  );
}

let registry: ReturnType<typeof operationRegistry>;
let server: Scope.Closeable;
let consumer: Scope.Closeable;
let port: Port;
let call: ReturnType<typeof client>;

beforeEach(async () => {
  registry = operationRegistry();
  server = Scope.makeUnsafe();
  consumer = Scope.makeUnsafe();
  port = await Effect.runPromise(Scope.provide(serveBackend(registry), server));
  call = client(port, consumer);
});
afterEach(async () => {
  await Effect.runPromise(Scope.close(consumer, Exit.void));
  await Effect.runPromise(Scope.close(server, Exit.void));
  bindAccountEvents();
});

it.each([
  new ProviderSignedOut({ message: "Sign in" }),
  new ProviderOffline({ message: "Offline" }),
  new ProviderRateLimited({ message: "Slow down", retryAt: 12345 }),
])("preserves $_tag through a structured clone", async (error) => {
  registry.bind("gmail", { listAccounts: () => Effect.fail(error) });
  const received = await Effect.runPromise(Effect.flip(call("gmail:listAccounts", undefined)));
  expect(received).toBeInstanceOf(error.constructor);
  expect(received).toMatchObject(error);
});

it("hands Effect's reporter the error it logged, so reports can tell it's the same failure", async () => {
  const reported: unknown[] = [];
  const reporter: ErrorReporter.ErrorReporter = {
    [ErrorReporter.TypeId]: ErrorReporter.TypeId,
    report: ({ cause }) => void reported.push(Cause.squash(cause)),
  };
  const reporting = await Effect.runPromise(
    Scope.provide(serveBackend(registry), server).pipe(
      Effect.provide(ErrorReporter.layer([reporter])),
    ),
  );
  registry.bind("gmail", {
    listAccounts: () => Effect.fail(new ProviderOffline({ message: "Offline" })),
  });
  const list = client(reporting, consumer)("gmail:listAccounts", undefined);
  await Effect.runPromise(Effect.flip(list));
  expect(reported).toHaveLength(1);
  expect(reported[0]).toBe(vi.mocked(logger.failure).mock.lastCall?.[2]);
});

it("keeps an uncertain send separate and never repeats it", async () => {
  const submit = vi.fn(() =>
    Effect.fail(new SendUncertain({ draftId: "d", cause: new Error("private") })),
  );
  registry.bind("gmail", { sendMessage: submit });
  const failure = await Effect.runPromise(
    Effect.flip(
      call("gmail:sendMessage", {
        accountId: "a",
        to: "user@example.test",
        subject: "subject",
        body: "body",
      }),
    ),
  );
  expect(failure).toBeInstanceOf(SendUncertain);
  expect(failure).toMatchObject({ draftId: "d" });
  expect(failure.cause).toBeUndefined();
  expect(submit).toHaveBeenCalledOnce();
});

it("checks both directions and keeps serving after a defect", async () => {
  const run = vi.fn(() => Effect.succeed(17));
  const remove = registry.contribute("gmail:getCachedLabelIds", run);
  await expect(
    Effect.runPromise(call("gmail:getCachedLabelIds", { accountId: "a", messageId: 17 as never })),
  ).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  const read = () =>
    Effect.runPromise(call("gmail:getCachedLabelIds", { accountId: "a", messageId: "m" }));
  await expect(read()).rejects.toThrow();
  remove();
  await expect(read()).rejects.toBeInstanceOf(ExtensionUnavailable);
  registry.contribute("gmail:getCachedLabelIds", () => Effect.succeed(["INBOX"]));
  await expect(read()).resolves.toEqual(["INBOX"]);
});

it("streams a long answer in order and drops an outstanding read from another account", async () => {
  const rows = Array.from({ length: 140 }, (_, i) => ({ role: "user" as const, text: String(i) }));
  const waiting = gate();
  bindAccountEvents("current");
  const remove = registry.contribute("agent:sessionMessages", () => Effect.succeed(rows), true);
  const read = () =>
    Effect.runPromise(
      Stream.runCollect(
        call("agent:sessionMessages", { owner: "current", provider: "test", sessionId: "session" }),
      ),
    );
  await expect(read()).resolves.toEqual(rows);
  remove();
  registry.contribute(
    "agent:sessionMessages",
    () =>
      Effect.promise(async () => {
        await waiting.promise;
        return rows;
      }),
    true,
  );
  const pending = read();
  bindAccountEvents("other");
  waiting.resolve();
  await expect(pending).rejects.toBeInstanceOf(AccountChanged);
});

it.each([
  { change: "account", count: 140, failure: AccountChanged },
  { change: "extension", count: 1, failure: ExtensionUnavailable },
  { change: "registration", count: 140, failure: ExtensionUnavailable },
])(
  "rejects a stream if its $change changed while waiting for an Ack",
  async ({ change, count, failure }) => {
    bindAccountEvents("current");
    const rows = Array.from({ length: count }, (_, i) => ({
      role: "user" as const,
      text: String(i),
    }));
    const read = () => Effect.succeed(rows);
    let active = Symbol();
    const register = () => registry.contribute("agent:sessionMessages", read, true, () => active);
    const remove = register();
    let chunks = 0;
    const reader = client((message, respond) => {
      if (message._tag === "Ack" && chunks === 1) {
        if (change === "account") bindAccountEvents("current");
        else if (change === "extension") active = Symbol();
        else {
          remove();
          register();
        }
      }
      port(message, (response) => {
        if (response._tag === "Chunk") chunks++;
        respond(response);
      });
    }, consumer);
    const result = Effect.runPromise(
      Stream.runCollect(
        reader("agent:sessionMessages", {
          owner: "current",
          provider: "test",
          sessionId: "session",
        }),
      ),
    );
    await expect(result).rejects.toBeInstanceOf(failure);
    expect(chunks).toBe(1);
  },
);

it("keeps a send receipt after the account and extension change", async () => {
  bindAccountEvents("current");
  let active = Symbol();
  registry.bind(
    "gmail",
    {
      sendMessage: () =>
        Effect.sync(() => {
          bindAccountEvents("other");
          active = Symbol();
          return { status: "sent" as const, messageId: "receipt" };
        }),
    },
    { current: () => active, keepOutcome: ["sendMessage"] },
  );
  await expect(
    Effect.runPromise(
      call("gmail:sendMessage", {
        accountId: "a",
        to: "user@example.test",
        subject: "subject",
        body: "body",
      }),
    ),
  ).resolves.toEqual({ status: "sent", messageId: "receipt" });
});

it("rejects new calls when the backend scope closes", async () => {
  await Effect.runPromise(Scope.close(server, Exit.void));
  await expect(Effect.runPromise(call("settings:get", undefined))).rejects.toBeInstanceOf(
    BackendStopped,
  );
});

it("rejects incomplete conflicts instead of returning a successful draft save", async () => {
  registry.contribute("gmail:saveDraft", () => Effect.succeed({ conflict: true, draftId: "d" }));
  await expect(
    Effect.runPromise(
      call("gmail:saveDraft", {
        accountId: "a",
        to: "user@example.test",
        subject: "subject",
        body: "body",
      }),
    ),
  ).rejects.toThrow();
});

it("checks settings before applying a patch and keeps internal causes local", async () => {
  const apply = vi.fn(() => Effect.fail(new Error("Cannot write")));
  registry.bind("settings", { set: apply });
  await expect(
    Effect.runPromise(call("settings:set", { unknown: true } as never)),
  ).rejects.toThrow();
  expect(apply).not.toHaveBeenCalled();
  await expect(
    Effect.runPromise(call("settings:set", { usageAnalytics: false })),
  ).rejects.toMatchObject({ _tag: "OperationFailed", message: "Cannot write" });
  expect(apply).toHaveBeenCalledOnce();
});

it("passes attachment bytes to the host without an intermediate buffer or text encoding", async () => {
  const bytes = new Uint8Array(4 * 1024 * 1024);
  bytes[bytes.length - 1] = 97;
  registry.contribute("desktop:attachmentBytes", () => Effect.succeed(bytes));
  const read = openClient(Backend, port, consumer);
  const input = { accountId: "a", messageId: "m", attachmentId: "part" };
  expect((await Effect.runPromise(read("desktop:attachmentBytes", input))) === bytes).toBe(true);
  const copied = await Effect.runPromise(call("desktop:attachmentBytes", input));
  expect(copied).toBeInstanceOf(Uint8Array);
  expect(copied.byteLength).toBe(bytes.byteLength);
  expect(copied.at(-1)).toBe(97);
});

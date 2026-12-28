import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const logger = vi.hoisted(() => ({ info: vi.fn(), failure: vi.fn() }));
vi.mock("./logger.ts", () => ({ logger }));
vi.mock("./connections/account-store.ts", () => {
  const accounts: Record<string, { provider: string; host?: string }> = {
    "me@gmail.com": { provider: "gmail" },
    "me@icloud.com": { provider: "imap", host: "imap.mail.me.com" },
    "me@smith-family.com": { provider: "imap", host: "mail.smith-family.com" },
  };
  return {
    isAccountId: (id: string) => id in accounts,
    providerKindOf: (id: string) => accounts[id]?.provider ?? "gmail",
    imapHostOf: (id: string) => accounts[id]?.host ?? null,
  };
});

import { SignInCancelledError, SignInTimedOutError } from "./identity/google.ts";
import { SyncCancelled } from "./connections/requests.ts";
import * as Effect from "effect/Effect";
import { bindAccountEvents } from "./account-copy.ts";
import { evaluate } from "./effects.ts";
import { operationRegistry } from "./operations.ts";

const registry = operationRegistry();
const handle = (channel: string, handler: () => never) =>
  registry.contribute(channel, () => evaluate(handler));
import { reportFailure } from "./support/operation-errors.ts";
const callHandler = async (channel: string, params: unknown) => {
  const error = await Effect.runPromise(Effect.flip(registry.request(channel, params)));
  reportFailure(channel, params, error);
  return error.message;
};
import { MailProtocolError, NeedsPassword } from "./connections/protocol-errors.ts";

describe("a handler that fails", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reports a real failure", async () => {
    handle("test:broken", () => {
      throw new Error("Google OAuth authorization failed: invalid_grant");
    });
    expect(await callHandler("test:broken", undefined)).toBe(
      "Google OAuth authorization failed: invalid_grant",
    );
    expect(logger.failure).toHaveBeenCalledOnce();
  });

  it("says what kind of mailbox it failed in, never which server a custom domain uses", async () => {
    const operation = "test:mailbox";
    handle("test:mailbox", () => {
      throw new Error("Only your own folders can be renamed.");
    });
    const tagsFor = async (params: unknown) => {
      logger.failure.mockClear();
      await callHandler("test:mailbox", params);
      return logger.failure.mock.calls[0]![3];
    };
    expect(await tagsFor({ accountId: "me@gmail.com" })).toEqual({ operation, provider: "gmail" });
    expect(await tagsFor({ accountId: "me@icloud.com" })).toEqual({
      operation,
      provider: "imap",
      server: "imap.mail.me.com",
    });
    expect(await tagsFor({ accountId: "me@smith-family.com" })).toEqual({
      operation,
      provider: "imap",
      server: "other",
    });
    expect(await tagsFor({ accountId: "someone@else.com" })).toEqual({ operation });
    expect(await tagsFor(undefined)).toEqual({ operation });
  });

  it("returns a cancelled read without reporting a failure when a mailbox is removed", async () => {
    const cancellation = new SyncCancelled("team@contoso.example");
    handle("test:removed", () => {
      throw cancellation;
    });
    expect(await callHandler("test:removed", undefined)).toBe(cancellation.message);
    expect(logger.failure).not.toHaveBeenCalled();
  });

  it("doesn't report a sign-in the user left or cancelled, and keeps its message", async () => {
    handle("test:timedOut", () => {
      throw new SignInTimedOutError({
        message: "Google sign-in timed out. Try adding the account again.",
      });
    });
    handle("test:cancelled", () => {
      throw new SignInCancelledError();
    });
    expect(await callHandler("test:timedOut", undefined)).toBe(
      "Google sign-in timed out. Try adding the account again.",
    );
    expect(await callHandler("test:cancelled", undefined)).toBe("Sign-in was cancelled.");
    expect(logger.failure).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledOnce();
  });

  // OTTER-MAIL-DESKTOP-X and -Y: the mailbox asks for its password, and adding one says why.
  it("doesn't report an IMAP password that's missing or refused, and keeps its message", async () => {
    handle("test:noPassword", () => {
      throw new NeedsPassword("me@icloud.com");
    });
    handle("test:refused", () => {
      throw new Error(
        "imap.mail.me.com didn't accept the password for me. It needs an app password.",
        {
          cause: new MailProtocolError("AUTHENTICATE failed: Authentication failed.", "auth"),
        },
      );
    });
    expect(await callHandler("test:noPassword", undefined)).toBe(
      "Enter the password for me@icloud.com to sync it.",
    );
    expect(await callHandler("test:refused", undefined)).toBe(
      "imap.mail.me.com didn't accept the password for me. It needs an app password.",
    );
    expect(logger.failure).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledTimes(2);
  });

  it("still reports an IMAP server that fails for its own reasons", async () => {
    handle("test:unwell", () => {
      throw new Error("imap.example.com (port 993): LOGIN failed", {
        cause: new MailProtocolError("LOGIN failed: [UNAVAILABLE] Try later", "server"),
      });
    });
    await callHandler("test:unwell", undefined);
    expect(logger.failure).toHaveBeenCalledOnce();
  });
});

it("checks an agent request's active copy without forwarding the owner to a provider", async () => {
  const registry = operationRegistry();
  const run = vi.fn((params: unknown) => Effect.succeed(params));
  registry.contribute("fixture:connect", run, true);
  registry.bind("agent", { cancel: () => Effect.succeed({ ok: true }) });
  const call = (name: string, input: unknown) => Effect.runPromise(registry.request(name, input));
  bindAccountEvents("first");
  const payload = { provider: "same", requestId: "ask", owner: "first" };
  await expect(call("fixture:connect", payload)).resolves.toEqual({
    provider: "same",
    requestId: "ask",
  });
  bindAccountEvents("first", false);
  await expect(call("fixture:connect", payload)).rejects.toThrow("The Otter account changed.");
  bindAccountEvents("second");
  await expect(call("agent:cancel", payload)).rejects.toThrow("The Otter account changed.");
  expect(run).toHaveBeenCalledOnce();
  bindAccountEvents();
});

it("only accepts standalone requests when there is no active or retained copy", async () => {
  const registry = operationRegistry();
  const run = vi.fn((params: unknown) => Effect.succeed(params));
  registry.contribute("fixture:add", run, true);
  const call = (name: string, input: unknown) => Effect.runPromise(registry.request(name, input));
  const request = () => call("fixture:add", { owner: null, title: "Test" });
  bindAccountEvents();
  await expect(request()).resolves.toEqual({ title: "Test" });
  for (const active of [true, false]) {
    bindAccountEvents("first", active);
    await expect(request()).rejects.toThrow("The Otter account changed.");
  }
  expect(run).toHaveBeenCalledOnce();
  bindAccountEvents();
});

it("discards a late reply even if the owner reconnects to the same copy", async () => {
  const registry = operationRegistry();
  bindAccountEvents("first");
  registry.contribute(
    "fixture:connect",
    () =>
      Effect.sync(() => {
        bindAccountEvents("first", false);
        bindAccountEvents("first");
        return "stale";
      }),
    true,
  );
  const call = (name: string, input: unknown) => Effect.runPromise(registry.request(name, input));
  await expect(call("fixture:connect", { owner: "first" })).rejects.toThrow(
    "The Otter account changed.",
  );
  bindAccountEvents();
});

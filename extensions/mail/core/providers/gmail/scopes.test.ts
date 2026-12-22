import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  GMAIL_ACCESS_MISSING_MESSAGE,
  GOOGLE_UNAVAILABLE_MESSAGE,
} from "@otter/runtime/identity/google";
import { logger } from "@otter/runtime/logger";
import { platform, setPlatform, type Platform } from "@otter/runtime/platform";
import { describeError, errorKind, GmailApiError } from "./errors.ts";
import { listLabelNames } from "./labels.ts";
import { getUnsubscribeHeaders } from "./messages.ts";
import { getSendAs } from "./settings.ts";
import { gmailProvider } from "./index.ts";

const insufficientScopes = {
  error: {
    code: 403,
    message: "Request had insufficient authentication scopes.",
    errors: [{ reason: "insufficientPermissions" }],
    status: "PERMISSION_DENIED",
    details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }],
  },
};

let logged: { level: string; message: string }[];

beforeEach(() => {
  logged = [];
  setPlatform({
    google: { getAccessToken: async () => "token" },
    log: (level: string, _scope: string, message: string) => logged.push({ level, message }),
  } as unknown as Platform);
  vi.stubGlobal(
    "fetch",
    async () => new Response(JSON.stringify(insufficientScopes), { status: 403 }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a Gmail grant without access to mail", () => {
  it("asks to sign in again instead of failing as a Gmail error", async () => {
    const err = await Effect.runPromise(listLabelNames("me@example.com")).catch((e: unknown) => e);
    expect((err as Error).message).toBe(GMAIL_ACCESS_MISSING_MESSAGE);
    expect((err as Error).cause).toBeInstanceOf(GmailApiError);
    expect(errorKind(err)).toBe("auth");
    expect(describeError(err)).toBe(GMAIL_ACCESS_MISSING_MESSAGE);
  });

  it("is logged as a warning, not an error to report", async () => {
    const err = await Effect.runPromise(listLabelNames("me@example.com")).catch((e: unknown) => e);
    logger.failure("handlers", "gmail:labels failed", err);
    expect(logged).toEqual([{ level: "warn", message: "gmail:labels failed" }]);
  });

  it("keeps a missing settings scope for the signature to explain", async () => {
    expect(
      await Effect.runPromise(getSendAs("me@example.com", "me@example.com")).catch(
        (e: unknown) => e,
      ),
    ).toBeInstanceOf(GmailApiError);
    const err = await Effect.runPromise(
      gmailProvider.signatures!.set("me@example.com", "me@example.com", "<b>x</b>"),
    )
      .then(() => null)
      .catch((e: unknown) => e as Error);
    expect(err?.message).not.toBe(GMAIL_ACCESS_MISSING_MESSAGE);
    expect(err?.cause).toBeInstanceOf(GmailApiError);
  });
});

describe("Google's token endpoint failing on its side", () => {
  const err = new Error(`${GOOGLE_UNAVAILABLE_MESSAGE} (internal_failure)`);

  it("is passing trouble for sync to retry, not a sign-in to redo", () => {
    expect(errorKind(err)).toBe("network");
    expect(describeError(err)).not.toMatch(/sign in/i);
  });

  it("is logged as a warning, not an error to report", () => {
    logger.failure("handlers", "gmail:labels failed", err);
    expect(logged).toEqual([{ level: "warn", message: "gmail:labels failed" }]);
  });
});

describe("an iPhone token refresh", () => {
  const failRefresh = (message: string) =>
    setPlatform({
      ...platform(),
      google: { getAccessToken: () => Promise.reject(new Error(message)) },
    } as unknown as Platform);

  // What packages/mobile/ios/MailAuth.swift throws when the iPhone wakes offline.
  it.each([
    "Couldn't reach Google to refresh the sign-in: network error -1001.",
    "Timed out waiting for another Google request. Check the network and try again.",
  ])("waits for the connection: %s", async (message) => {
    failRefresh(message);
    const err = await Effect.runPromise(listLabelNames("me@example.com")).catch((e: unknown) => e);
    expect(errorKind(err)).toBe("network");
  });

  it("reports any other failure", async () => {
    failRefresh("Couldn't refresh the Google sign-in. Try again.");
    const err = await Effect.runPromise(listLabelNames("me@example.com")).catch((e: unknown) => e);
    expect(errorKind(err)).toBeNull();
  });
});

describe("Gmail unsubscribe headers", () => {
  it("returns no headers when Gmail has deleted the message", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
    await expect(
      Effect.runPromise(getUnsubscribeHeaders("me@example.com", "deleted")),
    ).resolves.toEqual({
      listUnsubscribe: "",
      oneClick: false,
    });
  });

  it("surfaces authentication failures", async () => {
    await expect(
      Effect.runPromise(getUnsubscribeHeaders("me@example.com", "message")),
    ).rejects.toThrow(GMAIL_ACCESS_MISSING_MESSAGE);
  });
});

it("keeps Gmail quota and scope refusals distinct even when both use 403", () => {
  const limit = new GmailApiError(403, "Forbidden", "userRateLimitExceeded", 1000, 1234);
  expect(limit.reason).toMatchObject({ _tag: "ProviderRateLimited", retryAt: 1234, status: 403 });
  expect(errorKind(limit)).toBe("rateLimit");
  const scope = new GmailApiError(403, "Forbidden", "insufficientPermissions");
  expect(scope.reason._tag).toBe("ProviderSignedOut");
  expect(errorKind(scope)).toBe("auth");
});

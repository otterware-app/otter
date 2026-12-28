import { setTestHttpClient, testHttpClient } from "@otter/runtime/testing";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  GMAIL_ACCESS_MISSING_MESSAGE,
  GOOGLE_UNAVAILABLE_MESSAGE,
} from "@otter/runtime/identity/google";
import { logger } from "@otter/runtime/logger";
import { type Platform } from "@otter/runtime/platform";
import { testHost, setTestHost } from "@otter/runtime/testing";
import { gmailMessage, googleFailure, gmailFailure } from "./errors.ts";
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
  setTestHost({
    google: { getAccessToken: () => Effect.succeed("token") },
    log: (level: string, _scope: string, message: string) => logged.push({ level, message }),
  } as unknown as Platform);
  setTestHttpClient(
    testHttpClient(async () => new Response(JSON.stringify(insufficientScopes), { status: 403 })),
  );
});

afterEach(() => {
  setTestHttpClient();
});

describe("a Gmail grant without access to mail", () => {
  it("asks to sign in again instead of failing as a Gmail error", async () => {
    const err = await Effect.runPromise(listLabelNames("me@example.com")).catch((e: unknown) => e);
    expect((err as Error).message).toBe(GMAIL_ACCESS_MISSING_MESSAGE);
    expect(err).toMatchObject({ _tag: "ProviderSignedOut", code: "insufficientPermissions" });

    expect(gmailMessage(err)).toBe(GMAIL_ACCESS_MISSING_MESSAGE);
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
    ).toMatchObject({ _tag: "ProviderSignedOut" });
    const err = await Effect.runPromise(
      gmailProvider.signatures!.set("me@example.com", "me@example.com", "<b>x</b>"),
    )
      .then(() => null)
      .catch((e: unknown) => e as Error);
    expect(err?.message).not.toBe(GMAIL_ACCESS_MISSING_MESSAGE);
    expect(err?.cause).toMatchObject({ _tag: "ProviderSignedOut" });
  });
});

describe("Google's token endpoint failing on its side", () => {
  const err = googleFailure(new Error(`${GOOGLE_UNAVAILABLE_MESSAGE} (internal_failure)`));

  it("is passing trouble for sync to retry, not a sign-in to redo", () => {
    expect(err).toMatchObject({ _tag: "ProviderOffline" });
    expect(gmailMessage(err)).not.toMatch(/sign in/i);
  });

  it("is logged as a warning, not an error to report", () => {
    logger.failure("handlers", "gmail:labels failed", err);
    expect(logged).toEqual([{ level: "warn", message: "gmail:labels failed" }]);
  });
});

describe("an iPhone token refresh", () => {
  const failRefresh = (message: string) =>
    setTestHost({
      ...testHost(),
      google: { getAccessToken: () => Effect.fail(new Error(message)) },
    } as unknown as Platform);

  // What packages/mobile/ios/MailAuth.swift throws when the iPhone wakes offline or runs out of background time.
  it.each([
    "Couldn't reach Google to refresh the sign-in: network error -1001.",
    "Timed out waiting for another Google request. Check the network and try again.",
    "iOS paused Otter before it could reach Google. Check the network and try again.",
  ])("waits for the connection: %s", async (message) => {
    failRefresh(message);
    const err = await Effect.runPromise(listLabelNames("me@example.com")).catch((e: unknown) => e);
    expect(err).toMatchObject({ _tag: "ProviderOffline" });
  });

  it("reports any other failure", async () => {
    failRefresh("Couldn't refresh the Google sign-in. Try again.");
    const err = await Effect.runPromise(listLabelNames("me@example.com")).catch((e: unknown) => e);
    expect(err).toMatchObject({ _tag: "OperationFailed" });
  });
});

describe("Gmail unsubscribe headers", () => {
  it("returns no headers when Gmail has deleted the message", async () => {
    setTestHttpClient(testHttpClient(async () => new Response(null, { status: 404 })));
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
  const limit = gmailFailure(403, "Forbidden", "userRateLimitExceeded", 1234);
  expect(limit).toMatchObject({ _tag: "ProviderRateLimited", retryAt: 1234, status: 403 });

  const scope = gmailFailure(403, "Forbidden", "insufficientPermissions");
  expect(scope._tag).toBe("ProviderSignedOut");
});

import * as Effect from "effect/Effect";
import { createHash } from "node:crypto";
import { createConnection } from "node:net";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { testClock } from "@otter/core/testing";
import { hostLayer, type Platform, SignInCancelledError, SignInTimedOutError } from "@otter/core";

import { loopbackSignIn } from "./loopback-sign-in.ts";

const requestMain = vi.hoisted(() => vi.fn());
vi.mock("../main-link.ts", () => ({ requestMain }));

const parameters = Effect.succeed({ client_id: "desktop", scope: "email" });
const signIn = loopbackSignIn("Microsoft", "https://id.example.test/authorize");

function nextConsent() {
  return new Promise<URLSearchParams>((resolve) => {
    requestMain.mockImplementationOnce(async (_: string, { url }: { url: string }) => {
      resolve(new URL(url).searchParams);
    });
  });
}

function callback(consent: URLSearchParams) {
  const target = new URL(consent.get("redirect_uri")!);
  expect(target.hostname).toBe("localhost");
  target.hostname = "127.0.0.1";
  target.searchParams.set("state", consent.get("state")!);
  return target;
}

afterEach(() => {
  signIn.cancelSignIn();
  requestMain.mockReset();
});

it("cancels while credentials are still loading, before opening a browser", async () => {
  const result = Effect.runPromise(signIn.authorize(Effect.never));
  signIn.cancelSignIn();
  await expect(result).rejects.toBeInstanceOf(SignInCancelledError);
  expect(requestMain).not.toHaveBeenCalled();
});

it("keeps Google desktop clients on loopback when another client holds the registered port", async () => {
  const first = loopbackSignIn("Google", "https://id.example.test/authorize");
  const second = loopbackSignIn("Google", "https://id.example.test/authorize");
  const launch = async (client: typeof first) => {
    const opened = nextConsent();
    const result = Effect.runPromise(client.authorize(parameters));
    const consent = await opened;
    const target = new URL(consent.get("redirect_uri")!);
    expect(target.hostname).toBe("127.0.0.1");
    target.searchParams.set("state", consent.get("state")!);
    target.searchParams.set("code", "test");
    return { result, target };
  };
  try {
    const a = await launch(first);
    const b = await launch(second);
    expect(b.target.port).not.toBe(a.target.port);
    for (const { result, target } of [a, b]) {
      expect((await fetch(target)).status).toBe(200);
      expect((await result).code).toBe("test");
    }
  } finally {
    first.cancelSignIn();
    second.cancelSignIn();
  }
});

it("only accepts the latest of three overlapping authorizations", async () => {
  const opened = nextConsent();
  const first = Effect.runPromise(signIn.authorize(parameters));
  const old = callback(await opened);
  const latest = nextConsent();
  const second = Effect.runPromise(signIn.authorize(parameters));
  const third = Effect.runPromise(signIn.authorize(parameters));
  await Promise.all(
    [first, second].map((attempt) => expect(attempt).rejects.toBeInstanceOf(SignInCancelledError)),
  );
  const consent = await latest;
  expect(requestMain).toHaveBeenCalledTimes(2);
  const target = callback(consent);
  if (target.port !== old.port) await expect(fetch(old)).rejects.toThrow();
  expect((await fetch(new URL("/favicon.ico", target))).status).toBe(404);
  target.searchParams.set("code", "latest");
  const response = await fetch(target);
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("Signed in");
  const result = await third;
  expect(result.code).toBe("latest");
  expect(result.redirectUri).toBe(consent.get("redirect_uri"));
  expect(createHash("sha256").update(result.verifier).digest("base64url")).toBe(
    consent.get("code_challenge"),
  );
  await expect(fetch(target)).rejects.toThrow();
});

it("closes half-open callback connections when cancelled", async () => {
  const opened = nextConsent();
  const result = Effect.runPromise(signIn.authorize(parameters));
  const target = callback(await opened);
  const socket = createConnection(Number(target.port), target.hostname);
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
    socket.write("GET / HTTP/1.1\r\n");
    signIn.cancelSignIn();
    await expect(result).rejects.toBeInstanceOf(SignInCancelledError);
    await closed;
  } finally {
    socket.destroy();
  }
});

it("releases the port on a browser-launch failure", async () => {
  requestMain.mockRejectedValueOnce(new Error("No default browser"));
  await expect(Effect.runPromise(signIn.authorize(parameters))).rejects.toThrow(
    "No default browser",
  );
  const consent = new URL(requestMain.mock.calls[0]![1].url).searchParams;
  await expect(fetch(callback(consent))).rejects.toThrow();
});

it("times out and closes the listener without a browser response", async () => {
  const time = await testClock();
  try {
    const opened = nextConsent();
    const failure = expect(time.run(signIn.authorize(parameters))).rejects.toBeInstanceOf(
      SignInTimedOutError,
    );
    const target = callback(await opened);
    await time.adjust(5 * 60_000);
    await failure;
    await expect(fetch(target)).rejects.toThrow();
  } finally {
    await time.close();
  }
});

it.each([
  ["access_denied", "Sign-in was cancelled."],
  ["login_required", "Microsoft sign-in failed: Choose another account"],
  ["wrong_state", "Microsoft sign-in returned an unexpected state."],
])("rejects a callback with %s and closes its port", async (error, message) => {
  const opened = nextConsent();
  const failure = expect(Effect.runPromise(signIn.authorize(parameters))).rejects.toThrow(message);
  const target = callback(await opened);
  target.searchParams.set("error", error);
  target.searchParams.set("error_description", "Choose another account");
  if (error === "wrong_state") target.searchParams.set("state", "out-of-date");
  const response = await fetch(target);
  expect(response.status).toBe(400);
  expect(await response.text()).not.toContain("Choose another account");
  await failure;
  await expect(fetch(target)).rejects.toThrow();
});

it("keeps overlapping consent flows in separate backends independent", async () => {
  const launch = async () => {
    const opened = nextConsent();
    const result = Effect.runPromise(
      signIn.authorize(parameters).pipe(Effect.provide(hostLayer({} as Platform))),
    );
    const target = callback(await opened);
    return { target, result };
  };
  const a = await launch();
  const b = await launch();
  for (const [holder, code] of [
    [b, "second"],
    [a, "first"],
  ] as const) {
    holder.target.searchParams.set("code", code);
    expect((await fetch(holder.target)).status).toBe(200);
    await expect(holder.result).resolves.toMatchObject({ code });
  }
});

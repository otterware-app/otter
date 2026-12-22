import { Command } from "commander";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { afterEach, expect, it, vi } from "vite-plus/test";
import open from "open";
import { pollDeviceToken, registerAuthCommands } from "../src/auth";
import { ApiClient } from "../src/client";

vi.mock("open", () => ({ default: vi.fn() }));
vi.mock("../src/config", () => ({
  getProfile: () =>
    Effect.succeed({
      name: "test",
      profile: { apiUrl: "https://drive.example", accessToken: "old" },
    }),
  updateProfile: vi.fn(),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const client = new ApiClient({ apiUrl: "https://drive.example" });
const code = { device_code: "device", interval: 2 };
const failure = (error: string) =>
  Response.json({ error, error_description: error }, { status: 400 });

it("waits longer after slow_down, including every later pending poll", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(failure("slow_down"))
    .mockResolvedValueOnce(failure("authorization_pending"))
    .mockResolvedValueOnce(Response.json({ access_token: "approved", token_type: "Bearer" }));
  vi.stubGlobal("fetch", request);
  const token = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(pollDeviceToken(client, code, 20_000));
      yield* TestClock.adjust(1_999);
      expect(request).not.toHaveBeenCalled();
      for (const count of [1, 2]) {
        yield* TestClock.adjust(1);
        expect(request).toHaveBeenCalledTimes(count);
        yield* TestClock.adjust(6_999);
        expect(request).toHaveBeenCalledTimes(count);
      }
      yield* TestClock.adjust(1);
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer())),
  );
  expect(token.access_token).toBe("approved");
  expect(request).toHaveBeenCalledTimes(3);
});

it.each([1_000, 2_000, 2_500])("expires at %i ms, even during a request", async (deadline) => {
  const request = vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((_, reject) =>
        init.signal?.addEventListener("abort", () => reject(new Error("cancelled"))),
      ),
  );
  vi.stubGlobal("fetch", request);
  const run = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(pollDeviceToken(client, code, deadline));
    yield* TestClock.adjust(deadline);
    return yield* Fiber.join(fiber);
  }).pipe(Effect.provide(TestClock.layer()));
  await expect(Effect.runPromise(run)).rejects.toThrow("expired");
  expect(request).toHaveBeenCalledTimes(deadline > 2_000 ? 1 : 0);
  if (deadline > 2_000) expect(request.mock.calls[0]![1].signal?.aborted).toBe(true);
});

it("aborts a pending token body when the login code expires", async () => {
  const request = vi.fn((_url: string, init: RequestInit) =>
    Promise.resolve(
      new Response(
        new ReadableStream({
          start(controller) {
            init.signal?.addEventListener("abort", () => controller.error(new Error("cancelled")));
          },
        }),
      ),
    ),
  );
  vi.stubGlobal("fetch", request);
  const run = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(pollDeviceToken(client, code, 2_500));
    yield* TestClock.adjust(2_500);
    return yield* Fiber.join(fiber);
  }).pipe(Effect.provide(TestClock.layer()));
  await expect(Effect.runPromise(run)).rejects.toThrow("expired");
  expect(request.mock.calls[0]![1].signal?.aborted).toBe(true);
});

it("stops immediately on a denial", async () => {
  const request = vi.fn().mockResolvedValueOnce(failure("access_denied"));
  vi.stubGlobal("fetch", request);
  const run = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(pollDeviceToken(client, code, 20_000));
    yield* TestClock.adjust(2_000);
    return yield* Fiber.join(fiber);
  }).pipe(Effect.provide(TestClock.layer()));
  await expect(Effect.runPromise(run)).rejects.toThrow("access_denied");
  expect(request).toHaveBeenCalledTimes(1);
});

it("respects --no-open and starts a new login without sending the old token", async () => {
  const request = vi.fn().mockResolvedValue(
    Response.json({
      ...code,
      user_code: "user",
      verification_uri: "/device",
      expires_in: 0,
    }),
  );
  vi.stubGlobal("fetch", request);
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const program = new Command();
  registerAuthCommands(
    program,
    (command) =>
      (...args) =>
        Effect.runPromise(command(...args)),
  );
  await expect(
    program.parseAsync(["auth", "login", "--no-open", "--url", "https://other.example"], {
      from: "user",
    }),
  ).rejects.toThrow("expired");
  expect(open).not.toHaveBeenCalled();
  expect(request.mock.calls[0]![1].headers.has("authorization")).toBe(false);
});

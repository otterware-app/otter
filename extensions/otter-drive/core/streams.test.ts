import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vite-plus/test";

import { setPlatform } from "@otter/core/testing";

import * as drive from "./drive.ts";

const run = Effect.runPromise;

vi.mock("@otter/core/extension-kit", async (original) => ({
  ...(await original<typeof import("@otter/core/extension-kit")>()),
  getOtterUser: () => ({ id: "u1" }),
  relayRequest: () => Effect.succeed({ token: "t1", expiresAt: Date.now() + 3_600_000 }),
}));

setPlatform({
  files: {
    read: async () => null,
    write: async () => {},
    remove: async () => {},
    list: async () => [],
  },
  secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
} as never);

describe("on a runtime whose Response can't hold a stream", () => {
  it("reads Drive's answers as they came", async () => {
    // As on the iPhone: expo/fetch answers with a stream, React Native's Response polyfill
    // makes a stream it's given into the text "[object ReadableStream]".
    const Native = Response;
    vi.stubGlobal(
      "Response",
      class extends Native {
        constructor(body?: BodyInit | null, init?: ResponseInit) {
          super(body instanceof ReadableStream ? String(body) : body, init);
        }
      },
    );
    vi.stubGlobal("fetch", async () => Native.json({ data: [] }));
    expect(await run(drive.folders())).toEqual([]);
    vi.unstubAllGlobals();
  });
});

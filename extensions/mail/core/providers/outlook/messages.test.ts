import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { setPlatform, type Platform } from "@otter/runtime/platform";
import { errorKind, forgetGraph, graph } from "@otter/runtime/connections/graph";
import { getMessage } from "./messages.ts";

vi.mock("../../storage/mail-store.ts", () => ({
  getMessageLabelIds: () => null,
  getKv: () => null,
  setKv: () => {},
}));

const ME = "me@contoso.test";
let pending: { path: string; answer: () => void }[];

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  pending = [];
});

afterEach(() => {
  forgetGraph(ME);
  vi.unstubAllGlobals();
});

describe("Outlook getMessage parallel fetch cancellation", () => {
  it("cancels a stalled MIME sibling and frees its Graph slot when metadata returns 404", async () => {
    let tokenCalls = 0;
    const asyncContext = () => ({
      run: (_v: unknown, fn: () => unknown) => fn(),
      get: () => undefined,
    });
    setPlatform({
      microsoft: {
        getAccessToken: () => {
          tokenCalls += 1;
          // Metadata gets a token right away; the sibling MIME request stalls waiting on a token.
          return tokenCalls === 1 ? Promise.resolve("token") : new Promise<string>(() => {});
        },
      },
      asyncContext,
    } as unknown as Platform);

    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({
            error: { code: "ErrorItemNotFound", message: "The specified object was not found." },
          }),
          { status: 404 },
        ),
    );

    const deadline = new AbortController();
    const failed = await Effect.runPromise(
      getMessage(ME, "m1", {
        signal: deadline.signal,
        mark: () => {},
      }),
    ).catch((err: unknown) => err);

    expect(errorKind(failed)).toBe("notFound");
    expect(tokenCalls).toBe(2);

    // Restore normal auth/fetch and verify all 4 Graph slots are immediately free.
    setPlatform({
      microsoft: { getAccessToken: async () => "token" },
      asyncContext,
    } as unknown as Platform);
    vi.stubGlobal(
      "fetch",
      (url: string) =>
        new Promise<Response>((resolve) =>
          pending.push({ path: new URL(url).pathname, answer: () => resolve(new Response("{}")) }),
        ),
    );

    const allFour = Array.from({ length: 4 }, (_, i) => graph(ME, `/after/${i}`));
    await settle();
    expect(pending).toHaveLength(4);
    for (const p of pending) p.answer();
    await Promise.all(allFour);
  });
});

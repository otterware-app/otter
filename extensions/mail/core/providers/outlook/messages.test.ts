import { setTestHttpClient, testHttpClient } from "@otter/runtime/testing";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/testing";
import { forgetGraph, tellGraph } from "@otter/runtime/connections/graph";
import { getMessage } from "./messages.ts";

vi.mock("../../storage/mail-store.ts", () => ({
  getMessageLabelIds: () => Effect.sync(() => null),
  getKv: () => Effect.sync(() => null),
  setKv: () => Effect.sync(() => {}),
}));

const ME = "me@contoso.test";
let pending: { path: string; answer: () => void }[];

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  pending = [];
});

afterEach(() => {
  forgetGraph(ME);
  setTestHttpClient();
});

describe("Outlook getMessage parallel fetch cancellation", () => {
  it("cancels a stalled MIME sibling and frees its Graph slot when metadata returns 404", async () => {
    let tokenCalls = 0;

    setTestHost({
      microsoft: {
        getAccessToken: () => {
          tokenCalls += 1;
          return tokenCalls === 1 ? Effect.succeed("token") : Effect.never;
        },
      },
    } as unknown as Platform);

    setTestHttpClient(
      testHttpClient(
        async () =>
          new Response(
            JSON.stringify({
              error: { code: "ErrorItemNotFound", message: "The specified object was not found." },
            }),
            { status: 404 },
          ),
      ),
    );

    const failed = await Effect.runPromise(
      getMessage(ME, "m1", {
        mark: () => {},
      }),
    ).catch((err: unknown) => err);

    expect(failed).toMatchObject({ _tag: "ProviderNotFound" });
    expect(tokenCalls).toBe(2);

    setTestHost({
      microsoft: { getAccessToken: () => Effect.succeed("token") },
    } as unknown as Platform);
    setTestHttpClient(
      testHttpClient(
        (url) =>
          new Promise<Response>((resolve) =>
            pending.push({
              path: new URL(String(url)).pathname,
              answer: () => resolve(new Response("{}")),
            }),
          ),
      ),
    );

    const allFour = Array.from({ length: 4 }, (_, i) =>
      Effect.runPromise(tellGraph(ME, `/after/${i}`)),
    );
    await settle();
    expect(pending).toHaveLength(4);
    for (const p of pending) p.answer();
    await Promise.all(allFour);
  });
});

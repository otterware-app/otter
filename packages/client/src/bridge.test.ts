import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import * as Stream from "effect/Stream";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { ProviderRateLimited } from "@otter/contracts/failures";
import { events } from "@otter/contracts/rpc/events";
import { eventStream, ipc, listen, request } from "./bridge.ts";
import { testPort } from "./testing.ts";

afterEach(() => vi.unstubAllGlobals());

it("decodes a late write failure and releases the subscription when the stream ends", async () => {
  const off = vi.fn();
  const on = vi.fn((_: string, send: (event: unknown) => void) => {
    const encode = S.encodeSync(S.toCodecIso(events["gmail:write-failed"]));
    send({ channel: "move", failure: { _tag: "ProviderRateLimited" } });
    send(
      structuredClone(
        encode({
          channel: "move",
          failure: new ProviderRateLimited({ message: "Try again", retryAt: 12345 }),
        }),
      ),
    );
    return off;
  });
  vi.stubGlobal("desktopBridge", { on });
  const received = await Effect.runPromise(
    eventStream("gmail:write-failed").pipe(Stream.take(1), Stream.runCollect),
  );
  expect(received[0]?.failure).toBeInstanceOf(ProviderRateLimited);
  expect(received[0]?.failure).toMatchObject({ retryAt: 12345 });
  expect(off).toHaveBeenCalledOnce();
});

it("checks events before notifying a synchronous subscriber", () => {
  const on = vi.fn();
  vi.stubGlobal("desktopBridge", { on });
  const receive = vi.fn();
  listen("calendar:changed", receive);
  const send = on.mock.calls[0]![1];
  send({ accountId: 7 });
  send({ accountId: "a" });
  expect(receive).toHaveBeenCalledExactlyOnceWith({ accountId: "a" });
});

it("allows tag recovery on the client without parsing a message", async () => {
  const rpc = testPort(() => {
    throw new ProviderRateLimited({ message: "Slow down", retryAt: 42 });
  });
  vi.stubGlobal("desktopBridge", { rpc });
  const result = request("gmail:listAccounts").pipe(
    Effect.catchTag("ProviderRateLimited", ({ retryAt }) => Effect.succeed(retryAt)),
  );
  await expect(Effect.runPromise(result)).resolves.toBe(42);
});

it("rejects malformed stream requests through the returned promise", async () => {
  const rpc = vi.fn();
  vi.stubGlobal("desktopBridge", { rpc });
  await expect(
    ipc("agent:sessionMessages", { provider: "demo", sessionId: 42 as never }),
  ).rejects.toThrow();
  expect(rpc).not.toHaveBeenCalled();
});

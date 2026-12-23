import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { FetchHttpClient } from "effect/http";
import { vi } from "vite-plus/test";
import { RelayTraceHeaders, relayClient } from "./relay-transport.ts";

it.effect("propagates consented traces only to the two Otter relay origins", () =>
  Effect.gen(function* () {
    let enabled = false;
    const reply = vi.fn<typeof fetch>(async () => Response.json({}));
    const send = Effect.fnUntraced(
      function* (origin: string) {
        const client = yield* relayClient(origin, "cookie");
        yield* client.get("/v1/me");
        const init = reply.mock.lastCall?.[1];
        const headers = new Headers(init?.headers);
        expect(headers.has("traceparent")).toBe(false);
        if (headers.has("sentry-trace")) expect(init?.redirect).toBe("error");
        return [headers.get("sentry-trace"), headers.get("baggage")];
      },
      Effect.provideService(FetchHttpClient.Fetch, reply),
      Effect.provideService(RelayTraceHeaders, () =>
        enabled ? { "sentry-trace": "trace", baggage: "context" } : undefined,
      ),
    );
    const relay = "https://relay.otterware.app";
    expect(yield* send(relay)).toEqual([null, null]);
    enabled = true;
    for (const origin of [relay, "https://relay.mail.otterware.app"])
      expect(yield* send(origin)).toEqual(["trace", "context"]);
    for (const origin of [
      "http://relay.otterware.app",
      relay + ".example.org",
      "https://gmail.googleapis.com",
    ])
      expect(yield* send(origin)).toEqual([null, null]);
    enabled = false;
    expect(yield* send(relay)).toEqual([null, null]);
  }),
);

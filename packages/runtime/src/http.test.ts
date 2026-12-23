import { gate, testHttpClient, testClock } from "./testing.ts";
import { DeviceInfo } from "./services.ts";
import { request } from "./identity/relay-transport.ts";
import * as Effect from "effect/Effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { expect, it, vi } from "vite-plus/test";
import { HttpTransport, httpClient, sdkFetch } from "./http.ts";

const transport = (reply: typeof globalThis.fetch) =>
  Effect.runPromise(
    sdkFetch.pipe(Effect.provideService(HttpClient.HttpClient, testHttpClient(reply))),
  );

it("keeps the SDK's pinned destination, grant and upload body without sending trace headers", async () => {
  const calls: Request[] = [];
  const send = await transport(async (input, init) => {
    expect(init?.body).toBeInstanceOf(ArrayBuffer);
    calls.push(new Request(input, init));
    return Response.json({ accepted: true });
  });
  const url = "https://varys.test/api/v1/threads/a/attachments/b?name=file";
  const bytes = new Uint8Array([0, 255, 42]);
  const response = await send(
    new Request(url, {
      method: "PUT",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Varys-Agent-Id": "pinned",
        Authorization: "Bearer grant",
      },
      body: bytes,
    }),
    { redirect: "error", credentials: "omit" },
  );
  expect(await response.json()).toEqual({ accepted: true });
  expect(calls).toHaveLength(1);
  const request = calls[0]!;
  expect(request).toMatchObject({ url, method: "PUT", redirect: "error", credentials: "omit" });
  expect(request.headers.get("x-varys-agent-id")).toBe("pinned");
  expect(request.headers.get("authorization")).toBe("Bearer grant");
  expect(request.headers.get("content-type")).toBe("application/octet-stream");
  expect(request.headers.has("traceparent")).toBe(false);
  expect(new Uint8Array(await request.arrayBuffer())).toEqual(bytes);
});

function stalled() {
  const started = gate();
  const aborted = vi.fn();
  const reply = vi.fn<typeof globalThis.fetch>(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        const signal = init!.signal!;
        signal.addEventListener("abort", () => {
          aborted();
          reject(signal.reason);
        });
        started.resolve();
      }),
  );
  return { reply, started: started.promise, aborted };
}

it("skips a gateway write cancelled before dispatch", async () => {
  const reply = vi.fn(async () => new Response());
  const send = await transport(reply);
  const controller = new AbortController();
  controller.abort();
  const pending = send("https://varys.test/api/v1/pairing/app", {
    method: "POST",
    signal: controller.signal,
  });
  await expect(pending).rejects.toBe(controller.signal.reason);
  expect(reply).not.toHaveBeenCalled();
});

it("cancels the gateway request when the SDK aborts", async () => {
  const { reply, started, aborted } = stalled();
  const send = await transport(reply);
  const controller = new AbortController();
  const pending = send(
    new Request("https://varys.test/.well-known/varys", { signal: controller.signal }),
  );
  await started;
  controller.abort();
  await expect(pending).rejects.toBe(controller.signal.reason);
  expect(aborted).toHaveBeenCalledOnce();
});

it("keeps the SDK's JSON request body, cookie policy and response headers through a host transport", async () => {
  const reply = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({ user: "a" }, { headers: { "set-auth-token": "fresh" } }),
  );
  const send = await Effect.runPromise(
    sdkFetch.pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.Fetch, reply),
    ),
  );
  const body = JSON.stringify({ provider: "google" });
  const result = await send("https://relay.test/v1/auth/sign-in/social", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "include",
    body,
  });
  expect(reply).toHaveBeenCalledOnce();
  expect(reply.mock.calls[0]![1]).toMatchObject({ method: "POST", credentials: "include", body });
  expect(result.headers.get("set-auth-token")).toBe("fresh");
  expect(await result.json()).toEqual({ user: "a" });
});

it("uses the supplied client ahead of the host and keeps tracing local in a span", async () => {
  const host = vi.fn(async () => Response.json("host"));
  const reply = vi.fn<typeof globalThis.fetch>(async () => Response.json("injected"));
  const read = Effect.gen(function* () {
    const span = yield* Effect.currentSpan;
    expect(span.name).toBe("local");
    const client = yield* httpClient;
    const response = yield* client.get("https://provider.test/");
    return yield* response.json;
  }).pipe(
    Effect.withSpan("local"),
    Effect.provideService(HttpClient.HttpClient, testHttpClient(host)),
    Effect.provideService(HttpTransport, { client: testHttpClient(reply) }),
  );
  expect(await Effect.runPromise(read)).toBe("injected");
  expect(host).not.toHaveBeenCalled();
  expect(reply).toHaveBeenCalledOnce();
  const headers = new Headers(reply.mock.calls[0]![1]?.headers);
  for (const header of ["traceparent", "tracestate", "b3", "x-b3-traceid"])
    expect(headers.has(header)).toBe(false);
});

function relay(reply: typeof globalThis.fetch, relaySession: "cookie" | "bearer" = "bearer") {
  return request("POST", "/v1/agent-sync", {
    token: relaySession === "bearer" ? "grant" : undefined,
    body: { client: "test" },
  }).pipe(
    Effect.provideService(DeviceInfo, {
      kind: "desktop",
      appVersion: "test",
      log() {},
      relayUrl: "https://relay.test",
      relaySession,
      broadcast() {},
      onResume: () => () => {},
      offlineDownloads: false,
    }),
    Effect.provideService(HttpClient.HttpClient, testHttpClient(reply)),
  );
}

it.each(["cookie", "bearer"] as const)(
  "uses the relay's %s session when posting",
  async (session) => {
    const reply = vi.fn<typeof globalThis.fetch>(async () => Response.json({ ok: true }));
    expect(await Effect.runPromise(relay(reply, session))).toEqual({ ok: true });
    const [url, init] = reply.mock.calls[0]!;
    expect(String(url)).toBe("https://relay.test/v1/agent-sync");
    expect(init?.credentials).toBe(session === "cookie" ? "include" : "omit");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      session === "cookie" ? null : "Bearer grant",
    );
  },
);

it("aborts a timed-out relay write without resending it", async ({ onTestFinished }) => {
  const time = await testClock();
  onTestFinished(time.close);
  const { reply, started, aborted } = stalled();
  const result = time.run(Effect.result(relay(reply)));
  await started;
  await time.adjust(19_999);
  expect(aborted).not.toHaveBeenCalled();
  await time.adjust(1);
  expect(await result).toMatchObject({ _tag: "Failure", failure: { _tag: "ProviderTimedOut" } });
  expect(aborted).toHaveBeenCalledOnce();
  expect(reply).toHaveBeenCalledOnce();
  expect(time.pending()).toBe(0);
});

it("rejects malformed JSON in a successful response without resending the write", async () => {
  const reply = vi.fn(async () => new Response("{"));
  await expect(Effect.runPromise(relay(reply))).rejects.toMatchObject({ _tag: "OperationFailed" });
  expect(reply).toHaveBeenCalledOnce();
});

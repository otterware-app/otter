import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { HttpClient } from "effect/http";
import { testClock, testHttpClient } from "@otter/runtime/testing";
import { expect, it, vi } from "vite-plus/test";
import { downloadChatFile, MAX_CHAT_FILE_BYTES } from "./files.ts";

const download = (reply: typeof globalThis.fetch) =>
  downloadChatFile("https://gateway.test/artifact?ticket=one-use").pipe(
    Effect.provideService(HttpClient.HttpClient, testHttpClient(reply)),
  );

it("rejects a declared oversized file without reading its body", async () => {
  const pull = vi.fn();
  const response = new Response(new ReadableStream({ pull }, { highWaterMark: 0 }), {
    headers: { "content-length": String(MAX_CHAT_FILE_BYTES + 1) },
  });
  await expect(Effect.runPromise(download(async () => response))).rejects.toMatchObject({
    _tag: "OperationFailed",
    message: "That file is too large to preview (50 MB max).",
  });
  expect(pull).not.toHaveBeenCalled();
});

it("cancels the response as soon as the bytes received exceed the limit", async () => {
  const chunk = new Uint8Array(1024 * 1024);
  const cancel = vi.fn();
  const body = new ReadableStream({
    pull(controller) {
      controller.enqueue(chunk);
    },
    cancel,
  });
  const reply = async () => new Response(body, { headers: { "content-length": "1" } });
  await expect(Effect.runPromise(download(reply))).rejects.toMatchObject({
    _tag: "OperationFailed",
    message: "That file is too large to preview (50 MB max).",
  });
  expect(cancel).toHaveBeenCalledOnce();
});

it("interrupts a stalled body at the download deadline", async () => {
  const time = await testClock();
  try {
    const reading = Deferred.makeUnsafe<void>();
    const cancel = vi.fn();
    const response = new Response(
      new ReadableStream(
        {
          pull() {
            Deferred.doneUnsafe(reading, Effect.void);
          },
          cancel,
        },
        { highWaterMark: 0 },
      ),
    );
    const pending = time.run(Effect.result(download(async () => response)));
    await time.run(Deferred.await(reading));
    await time.adjust(30_000);
    expect(await pending).toMatchObject({ _tag: "Failure", failure: { _tag: "ProviderTimedOut" } });
    expect(cancel).toHaveBeenCalledOnce();
    expect(time.pending()).toBe(0);
  } finally {
    await time.close();
  }
});

it("keeps the ticket out of a transport failure", async () => {
  const reply = vi.fn(async () => {
    throw new TypeError("fetch failed: ticket=one-use");
  });
  await expect(Effect.runPromise(download(reply))).rejects.toMatchObject({
    _tag: "ProviderOffline",
    message: "Couldn't load the file.",
  });
  expect(reply).toHaveBeenCalledOnce();
});

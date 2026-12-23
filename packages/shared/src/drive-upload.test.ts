import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { expect, it, vi } from "vite-plus/test";
import { publishDraft, publishVersion, uploadBytes } from "./drive-upload.ts";

const remote = {
  path: "a.txt",
  uploadUrl: "https://drive.example.com/upload",
  partSize: 3,
  multipart: true,
};

it("commits in part order when parallel chunks finish out of order", async () => {
  const gate = Deferred.makeUnsafe<void>();
  const ranges: number[][] = [];
  const complete = vi.fn();
  const progress = vi.fn();
  await Effect.runPromise(
    uploadBytes(remote, 8, {
      concurrency: 2,
      progress,
      put: ({ url, start, end }) =>
        Effect.gen(function* () {
          const partNumber = Number(new URL(url).searchParams.get("part"));
          ranges.push([start, end]);
          if (partNumber === 1) yield* Deferred.await(gate);
          if (partNumber === 3) yield* Deferred.succeed(gate, undefined);
          return { data: { partNumber, etag: "part-" + partNumber } };
        }),
      complete: (url, parts) => Effect.sync(() => complete(url, parts)),
    }),
  );
  expect(ranges).toEqual([
    [0, 3],
    [3, 6],
    [6, 8],
  ]);
  expect(progress.mock.calls.toSorted()).toEqual([
    [1, 3],
    [2, 3],
    [3, 3],
  ]);
  expect(complete).toHaveBeenCalledWith(
    remote.uploadUrl + "/complete",
    [1, 2, 3].map((partNumber) => ({ partNumber, etag: "part-" + partNumber })),
  );
});

it("refuses a receipt for the wrong part and never calls complete", async () => {
  const complete = vi.fn();
  await expect(
    Effect.runPromise(
      uploadBytes(remote, 3, {
        put: () => Effect.succeed({ data: { partNumber: 2, etag: "wrong" } }),
        complete,
      }),
    ),
  ).rejects.toThrow("confirm");
  expect(complete).not.toHaveBeenCalled();
});

it("aborts in-flight parts and discards the draft on interruption", async () => {
  const controller = new AbortController();
  const signals: AbortSignal[] = [];
  const complete = vi.fn();
  const discard = vi.fn(() => Effect.void);
  const published = Effect.runPromiseExit(
    publishDraft(
      Effect.succeed("draft"),
      () =>
        uploadBytes(remote, 9, {
          concurrency: 2,
          put: () =>
            Effect.promise((signal) => {
              signals.push(signal);
              return new Promise<never>((_, reject) =>
                signal.addEventListener("abort", () => reject(signal.reason)),
              );
            }),
          complete,
        }),
      discard,
    ),
    { signal: controller.signal },
  );
  await vi.waitFor(() => expect(signals).toHaveLength(2));
  controller.abort();
  expect(Exit.isFailure(await published)).toBe(true);
  expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
  expect(complete).not.toHaveBeenCalled();
  expect(discard).toHaveBeenCalledExactlyOnceWith("draft");
});

it("interrupts a sibling transfer on a failed part without masking the error", async () => {
  const failed = new Error("upload refused");
  const cancelled = vi.fn();
  const complete = vi.fn();
  await expect(
    Effect.runPromise(
      uploadBytes(remote, 9, {
        concurrency: 2,
        put: ({ start }) =>
          start
            ? Effect.fail(failed)
            : Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(cancelled))),
        complete,
      }),
    ),
  ).rejects.toBe(failed);
  expect(cancelled).toHaveBeenCalledOnce();
  expect(complete).not.toHaveBeenCalled();
});

const first = { path: "a.txt", uploadUrl: "https://drive.example.com/upload/a" };
const second = { path: "b.txt", uploadUrl: "https://drive.example.com/upload/b" };
const version = {
  entryPath: first.path,
  label: "Initial",
  files: [first, second].map(({ path }) => ({
    path,
    contentType: "text/plain",
    size: 4,
    sha256: "hash",
  })),
};

it.each([
  { reason: "a missing file", files: [first] },
  { reason: "a duplicate file", files: [first, second, first] },
  { reason: "an unknown file", files: [first, { ...second, path: "c.txt" }] },
  { reason: "a missing part size", files: [first, { ...second, multipart: true }] },
  { reason: "an empty upload URL", files: [first, { ...second, uploadUrl: "" }] },
  { reason: "a reused upload URL", files: [first, { ...second, uploadUrl: first.uploadUrl }] },
])("rejects a session with $reason before sending any bytes", async ({ files }) => {
  const post = vi.fn(() =>
    Effect.succeed({
      data: { id: "session", artifactId: "artifact", expiresAt: "2030-01-01T00:00:00Z", files },
    }),
  );
  const put = vi.fn(() => Effect.void);
  await expect(
    Effect.runPromise(
      publishVersion("artifact", version, {
        post,
        transfer: () => ({ put }),
      }),
    ),
  ).rejects.toThrow("upload session");
  expect(put).not.toHaveBeenCalled();
  expect(post).toHaveBeenCalledOnce();
});

it("refuses an empty multipart file without sending or completing any parts", async () => {
  const put = vi.fn();
  const complete = vi.fn();
  await expect(Effect.runPromise(uploadBytes(remote, 0, { put, complete }))).rejects.toThrow(
    "empty multipart",
  );
  expect(put).not.toHaveBeenCalled();
  expect(complete).not.toHaveBeenCalled();
});

it("discards only failed drafts and preserves the publish error if cleanup fails", async () => {
  const discard = vi.fn(() => Effect.fail(new Error("unavailable")));
  const publish = vi
    .fn()
    .mockReturnValueOnce(Effect.succeed("published"))
    .mockReturnValueOnce(Effect.fail(new Error("upload failed")));
  const send = () => Effect.runPromise(publishDraft(Effect.succeed("draft"), publish, discard));
  expect(await send()).toBe("published");
  expect(discard).not.toHaveBeenCalled();
  await expect(send()).rejects.toThrow("upload failed");
  expect(discard).toHaveBeenCalledExactlyOnceWith("draft");
});

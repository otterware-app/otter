import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vite-plus/test";

import { mockHttp, setTestHost, setTestHttpClient } from "@otter/core/testing";

import { signedIn } from "./account.ts";
import * as drive from "./drive.ts";
import { download } from "./transport.ts";
import { uploadVersion } from "./upload.ts";

const run = Effect.runPromise;

vi.mock("@otter/core/extension-kit", async (original) => ({
  ...(await original<typeof import("@otter/core/extension-kit")>()),
  getOtterUser: () => ({ id: "u1" }),
  relayRequest: () =>
    Effect.map(Clock.currentTimeMillis, (now) => ({ token: "t1", expiresAt: now + 3_600_000 })),
}));

setTestHost({
  kind: "mobile",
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
    const Native = Response;
    vi.stubGlobal(
      "Response",
      class extends Native {
        constructor(body?: BodyInit | null, init?: ResponseInit) {
          super(body instanceof ReadableStream ? String(body) : body, init);
        }
      },
    );
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.of(0, 255));
        controller.enqueue(Uint8Array.of(99, 128, 64, 1).subarray(1, 3));
        controller.close();
      },
    });
    mockHttp(async (url) =>
      url.endsWith("/folders")
        ? Native.json({ data: [] })
        : new Native(stream, { headers: { "content-type": "application/zip" } }),
    );
    try {
      expect(await run(drive.folders())).toEqual([]);
      expect(await run(download("/api/v1/artifacts/a1/download", "application/zip"))).toEqual({
        type: "application/zip",
        bytes: Uint8Array.of(0, 255, 128, 64),
      });
      expect(stream.locked).toBe(false);
    } finally {
      setTestHttpClient();
      vi.unstubAllGlobals();
    }
  });
});

it("sends the exact bytes of each part and never replays an unconfirmed publication", async () => {
  const target = "https://drive.otterware.app/upload";
  const file = {
    path: "movie.mp4",
    contentType: "video/mp4",
    bytes: Uint8Array.of(0, 255, 15, 32, 128),
  };
  const chunks: Uint8Array[] = [];
  const receipts: { partNumber: number; etag: string }[] = [];
  let published = 0;
  let completed: unknown;
  mockHttp(async (url, init) => {
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe("Bearer t1");
    expect(headers.get("x-otterdrive-folder")).toBe("f1");
    if (url.endsWith("/a1/uploads"))
      return Response.json({
        data: {
          id: "session",
          artifactId: "a1",
          expiresAt: "2030-01-01T00:00:00Z",
          files: [{ path: file.path, uploadUrl: target, multipart: true, partSize: 2 }],
        },
      });
    if (init.method === "PUT") {
      expect(headers.get("content-type")).toBe(file.contentType);
      expect(headers.get("x-content-sha256")).toMatch(/^[a-f0-9]{64}$/);
      if (!(init.body instanceof Uint8Array)) throw new Error("Missing file bytes.");
      chunks.push(init.body);
      const partNumber = Number(new URL(url).searchParams.get("part"));
      const receipt = { partNumber, etag: "part-" + partNumber };
      receipts.push(receipt);
      return Response.json({ data: receipt });
    }
    if (url === target + "/complete") {
      completed = await new Request(url, init).json();
      return new Response(null, { status: 204 });
    }
    if (url.endsWith("/uploads/session/complete")) {
      published++;
      throw new TypeError("fetch failed");
    }
    throw new Error("Unexpected request");
  });
  try {
    const auth = await run(signedIn);
    await expect(run(uploadVersion(auth, "f1", "a1", file, "Uploaded", 1))).rejects.toMatchObject({
      _tag: "ProviderOffline",
    });
    expect(chunks).toEqual([Uint8Array.of(0, 255), Uint8Array.of(15, 32), Uint8Array.of(128)]);
    expect(receipts.map((part) => part.partNumber)).toEqual([1, 2, 3]);
    expect(completed).toEqual({ parts: receipts });
    expect(published).toBe(1);
  } finally {
    setTestHttpClient();
  }
});

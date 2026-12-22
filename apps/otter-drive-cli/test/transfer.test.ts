import { ReadStream } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ApiClient } from "../src/client";
import { discoverFiles } from "../src/files";
import { publishFiles } from "../src/transfer";

const apiUrl = "https://drive.example";
const client = new ApiClient({ apiUrl });
const now = "2026-10-02T08:00:00Z";
const upload = `${apiUrl}/api/v1/uploads/session`;
const version = {
  id: "v1",
  number: 1,
  entryPath: "data.bin",
  label: "Initial",
  createdAt: now,
  createdBy: null,
  fileCount: 3,
  byteSize: 10,
  contentHash: "hash",
};
const artifact = {
  id: "doc",
  folderId: "folder",
  ownerUserId: null,
  slug: "doc",
  title: "Doc",
  description: "",
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  currentVersion: version,
  versionCount: 1,
  url: apiUrl,
};

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "otterdrive-transfer-"));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

it("streams exact part ranges, a whole file and an empty file without exposing local paths", async () => {
  const bytes = Buffer.from([0, 127, 128, 255, 4, 5, 6, 7]);
  await writeFile(join(root, "data.bin"), bytes);
  await writeFile(join(root, "empty.txt"), "");
  await writeFile(join(root, "notes.txt"), "ok");
  const files = await Effect.runPromise(discoverFiles(root));
  const input = { entryPath: "data.bin", label: "Initial", expectedCurrentVersion: 0, files };
  const received = new Map<string, Buffer>();
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/doc/uploads")) {
      expect(JSON.parse(String(init.body))).toEqual({
        ...input,
        files: files.map(({ path, size, contentType, sha256 }) => ({
          path,
          size,
          contentType,
          sha256,
        })),
      });
      return Response.json({
        data: {
          id: "session",
          artifactId: artifact.id,
          expiresAt: now,
          files: files
            .map(({ path }) => ({
              path,
              uploadUrl: `${upload}/files/${path}`,
              ...(path === "data.bin" ? { multipart: true, partSize: 3 } : {}),
            }))
            .toReversed(),
        },
      });
    }
    if (init.method === "PUT") {
      const target = new URL(url);
      const file = files.find(({ path }) => target.pathname.endsWith(`/${path}`))!;
      if (file.size) expect(init.body).toBeInstanceOf(ReadStream);
      const body = Buffer.from(await new Response(init.body).arrayBuffer());
      const headers = new Headers(init.headers);
      expect(headers.get("content-length")).toBe(String(body.length));
      expect(headers.get("content-type")).toBe(file.contentType);
      expect(headers.get("x-content-sha256")).toBe(file.sha256);
      expect(init.signal?.aborted).toBe(false);
      received.set(file.path + target.search, body);
      const partNumber = Number(target.searchParams.get("part"));
      return partNumber
        ? Response.json({ data: { partNumber, etag: `part-${partNumber}` } })
        : new Response(null, { status: 204 });
    }
    if (url === `${upload}/files/data.bin/complete`) {
      expect(JSON.parse(String(init.body))).toEqual({
        parts: [1, 2, 3].map((partNumber) => ({ partNumber, etag: `part-${partNumber}` })),
      });
      return new Response(null, { status: 204 });
    }
    expect(url).toBe(`${upload}/complete`);
    return Response.json({ data: { artifact, version } });
  });
  vi.stubGlobal("fetch", fetcher);
  const result = await Effect.runPromise(publishFiles(client, artifact.id, input));
  expect(result.data.version).toEqual(version);
  expect(received).toEqual(
    new Map([
      ["data.bin?part=1", bytes.subarray(0, 3)],
      ["data.bin?part=2", bytes.subarray(3, 6)],
      ["data.bin?part=3", bytes.subarray(6)],
      ["notes.txt", Buffer.from("ok")],
      ["empty.txt", Buffer.alloc(0)],
    ]),
  );
  expect(fetcher).toHaveBeenCalledTimes(8);
  expect(fetcher.mock.calls.at(-1)?.[0]).toBe(`${upload}/complete`);
});

it("closes a file if the request fails before reading it", async () => {
  const path = "notes.txt";
  await writeFile(join(root, path), "notes");
  const files = await Effect.runPromise(discoverFiles(root));
  let stream: ReadStream | undefined;
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (init.method === "POST")
      return Response.json({
        data: {
          id: "session",
          artifactId: artifact.id,
          expiresAt: now,
          files: [{ path, uploadUrl: `${upload}/files/notes` }],
        },
      });
    if (init.body instanceof ReadStream) stream = init.body;
    throw new Error("connection failed");
  });
  await expect(
    Effect.runPromise(
      publishFiles(client, artifact.id, {
        entryPath: path,
        label: "Initial",
        files,
      }),
    ),
  ).rejects.toThrow("connection failed");
  expect(stream?.destroyed).toBe(true);
});

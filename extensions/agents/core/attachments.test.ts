import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import { FileStorage } from "@otter/runtime/services";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { stageAttachment, stagedAttachmentUri } from "./attachments.ts";

const disk = new Map<string, Uint8Array>();
const files = FileStorage.of({
  uri: undefined,
  read: (path) => Effect.sync(() => disk.get(path) ?? null),
  write: (path, data) =>
    Effect.sync(() => {
      disk.set(path, typeof data === "string" ? new TextEncoder().encode(data) : data);
    }),
  remove: (path) => Effect.sync(() => void disk.delete(path)),
  list: (dir) =>
    Effect.sync(() =>
      [...disk.keys()]
        .filter((path) => path.startsWith(`${dir}/`))
        .map((path) => ({ name: path.slice(dir.length + 1), size: 1, modifiedAt: 0 })),
    ),
});
const run = Effect.runPromiseWith(Context.make(FileStorage, files));

describe("stagedAttachmentUri", () => {
  beforeEach(() => {
    disk.clear();
    files.uri = (path) => `file:///docs/${path}`;
  });

  it("finds the copy this device staged, by its id", async () => {
    const staged = await run(stageAttachment("Pasted image.png", "image/png", new Uint8Array([1])));
    await expect(run(stagedAttachmentUri(staged.id, "Pasted image.png"))).resolves.toBe(
      `file:///docs/${staged.path}`,
    );
  });

  it("has none once it's gone, on another device, for a made-up id, or where files have no URL", async () => {
    const staged = await run(stageAttachment("a.png", "image/png", new Uint8Array([1])));
    await expect(run(stagedAttachmentUri(crypto.randomUUID(), "a.png"))).resolves.toBeNull();
    await expect(run(stagedAttachmentUri(staged.id, "b.png"))).resolves.toBeNull();
    await expect(run(stagedAttachmentUri("../../secrets", "a.png"))).resolves.toBeNull();
    disk.clear();
    await expect(run(stagedAttachmentUri(staged.id, "a.png"))).resolves.toBeNull();
    await run(stageAttachment("c.png", "image/png", new Uint8Array([1])));
    files.uri = undefined;
    await expect(run(stagedAttachmentUri(staged.id, "c.png"))).resolves.toBeNull();
  });

  it("never mistakes one id for another sharing its first characters", async () => {
    const staged = await run(stageAttachment("a.png", "image/png", new Uint8Array([1])));
    const twin = `${staged.id.slice(0, 9)}${crypto.randomUUID().slice(9)}`;
    await expect(run(stagedAttachmentUri(twin, "a.png"))).resolves.toBeNull();
    const other = await run(stageAttachment("a.png", "image/png", new Uint8Array([2])));
    expect(other.path).not.toBe(staged.path);
    expect(staged.path).toContain(staged.id);
  });
});

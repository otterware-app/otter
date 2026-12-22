import * as Effect from "effect/Effect";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const disk = new Map<string, Uint8Array>();
const files = {
  uri: undefined as ((path: string) => string) | undefined,
  write: async (path: string, bytes: Uint8Array) => void disk.set(path, bytes),
  list: async (dir: string) =>
    [...disk.keys()]
      .filter((path) => path.startsWith(`${dir}/`))
      .map((path) => ({ name: path.slice(dir.length + 1), size: 1, modifiedAt: 0 })),
};
vi.mock("@otter/runtime/platform", () => ({ platform: () => ({ files }) }));

const { stageAttachment, stagedAttachmentUri } = await import("./attachments.ts");

describe("stagedAttachmentUri", () => {
  beforeEach(() => {
    disk.clear();
    files.uri = (path) => `file:///docs/${path}`;
  });

  it("finds the copy this device staged, by its id", async () => {
    const staged = await Effect.runPromise(
      stageAttachment("Pasted image.png", "image/png", new Uint8Array([1])),
    );
    await expect(
      Effect.runPromise(stagedAttachmentUri(staged.id, "Pasted image.png")),
    ).resolves.toBe(`file:///docs/${staged.path}`);
  });

  it("has none once it's gone, on another device, for a made-up id, or where files have no URL", async () => {
    const staged = await Effect.runPromise(
      stageAttachment("a.png", "image/png", new Uint8Array([1])),
    );
    await expect(
      Effect.runPromise(stagedAttachmentUri(crypto.randomUUID(), "a.png")),
    ).resolves.toBeNull();
    await expect(Effect.runPromise(stagedAttachmentUri(staged.id, "b.png"))).resolves.toBeNull();
    await expect(
      Effect.runPromise(stagedAttachmentUri("../../secrets", "a.png")),
    ).resolves.toBeNull();
    disk.clear();
    await expect(Effect.runPromise(stagedAttachmentUri(staged.id, "a.png"))).resolves.toBeNull();
    await Effect.runPromise(stageAttachment("c.png", "image/png", new Uint8Array([1])));
    files.uri = undefined;
    await expect(Effect.runPromise(stagedAttachmentUri(staged.id, "c.png"))).resolves.toBeNull();
  });

  it("never mistakes one id for another sharing its first characters", async () => {
    const staged = await Effect.runPromise(
      stageAttachment("a.png", "image/png", new Uint8Array([1])),
    );
    const twin = `${staged.id.slice(0, 9)}${crypto.randomUUID().slice(9)}`;
    await expect(Effect.runPromise(stagedAttachmentUri(twin, "a.png"))).resolves.toBeNull();
    const other = await Effect.runPromise(
      stageAttachment("a.png", "image/png", new Uint8Array([2])),
    );
    expect(other.path).not.toBe(staged.path);
    expect(staged.path).toContain(staged.id);
  });
});

import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { fetchImageAsDataUrl } from "@otter/runtime/images";
import { setKv } from "./mail-store.ts";
import { getSenderAvatar } from "./avatar-store.ts";

vi.mock("@otter/runtime/images", () => ({ fetchImageAsDataUrl: vi.fn() }));
vi.mock("../providers/index.ts", () => ({ findProvider: () => undefined }));
vi.mock("@otter/runtime/logger", () => ({ logger: { debug: vi.fn() } }));
vi.mock("./mail-store.ts", () => {
  const values = new Map<string, string>();
  return {
    getKv: (key: string) => Effect.succeed(values.get(key)),
    setKv: (key: string, value: string) => Effect.sync(() => values.set(key, value)),
  };
});

it("distinguishes a sender photo from a domain logo, including on a cache hit", async () => {
  const fetchImage = vi.mocked(fetchImageAsDataUrl);
  fetchImage.mockReturnValueOnce(Effect.succeed("photo"));
  expect(await Effect.runPromise(getSenderAvatar("work", "maya@example.org"))).toEqual({
    dataUrl: "photo",
    isLogo: false,
  });

  await Effect.runPromise(
    setKv("avatar2:team@example.org", JSON.stringify({ dataUrl: "old", fetchedAt: Date.now() })),
  );
  fetchImage
    .mockReturnValueOnce(Effect.succeed(null))
    .mockReturnValueOnce(Effect.succeed(null))
    .mockReturnValueOnce(Effect.succeed("logo"));
  const logo = { dataUrl: "logo", isLogo: true };
  expect(await Effect.runPromise(getSenderAvatar("work", "team@example.org"))).toEqual(logo);
  fetchImage.mockClear();
  expect(await Effect.runPromise(getSenderAvatar("work", "Team@example.org"))).toEqual(logo);
  expect(fetchImage).not.toHaveBeenCalled();
});

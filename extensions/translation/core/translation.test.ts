import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/testing";
import { detectLanguage, translateSegments } from "./translation.ts";

it("keeps detections within the backend that answered", async () => {
  for (const language of ["en", "fr"]) {
    setTestHost({
      translator: { detect: async () => ({ language, confidence: 1 }) },
    } as unknown as Platform);
    expect(await Effect.runPromise(detectLanguage("chat"))).toEqual({ language, confidence: 1 });
  }
});

it("ignores a cached answer with the right length but invalid text", async () => {
  const write = vi.fn(async () => {});
  setTestHost({
    files: { read: async () => new TextEncoder().encode("[null]"), write },
    translator: { translate: async () => ({ status: "ok", texts: ["Hello"] }) },
  } as unknown as Platform);
  expect(await Effect.runPromise(translateSegments(["Bonjour"], "fr", "en"))).toEqual({
    status: "ok",
    texts: ["Hello"],
  });
  expect(write).toHaveBeenCalledWith(expect.stringMatching(/^translation-cache\//), '["Hello"]');
});

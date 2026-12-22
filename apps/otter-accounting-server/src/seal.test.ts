import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";

import { open, seal } from "./seal.ts";

describe("sealing a key a user brings", () => {
  it("opens for the workspace it was sealed for, and no other", async () => {
    const sealed = await Effect.runPromise(
      seal("secret", "workspace-a", "-----BEGIN PRIVATE KEY-----"),
    );
    expect(sealed).not.toContain("PRIVATE KEY");
    expect(await Effect.runPromise(open("secret", "workspace-a", sealed))).toBe(
      "-----BEGIN PRIVATE KEY-----",
    );
    await expect(Effect.runPromise(open("secret", "workspace-b", sealed))).rejects.toThrow(
      "can't be read",
    );
    await expect(Effect.runPromise(open("another secret", "workspace-a", sealed))).rejects.toThrow(
      "can't be read",
    );
  });

  it("never seals the same key the same way twice", async () => {
    expect(await Effect.runPromise(seal("secret", "w", "key"))).not.toBe(
      await Effect.runPromise(seal("secret", "w", "key")),
    );
  });

  it("refuses without the server's secret", async () => {
    await expect(Effect.runPromise(seal(undefined, "w", "key"))).rejects.toThrow("no SECRETS_KEY");
  });
});

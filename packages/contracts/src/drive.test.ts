import * as S from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  createArtifactInputSchema,
  createUploadInputSchema,
  updateArtifactInputSchema,
} from "./drive.ts";

describe("artifact inputs", () => {
  it("normalizes create defaults", () => {
    const value = S.decodeUnknownSync(createArtifactInputSchema)({
      slug: "hello-world",
      title: "Hello world",
    });

    expect(value.entryPath).toBe("index.html");
  });

  it("rejects unsafe slugs and empty updates", () => {
    expect(() =>
      S.decodeUnknownSync(createArtifactInputSchema)({ slug: "../admin", title: "Bad" }),
    ).toThrow();
    expect(() => S.decodeUnknownSync(updateArtifactInputSchema)({})).toThrow();
  });

  it("accepts an explicit source version for edits without changing full uploads", () => {
    const upload = {
      label: "Edit",
      entryPath: "README.md",
      expectedCurrentVersion: 2,
      files: [
        {
          path: "README.md",
          contentType: "text/markdown",
          size: 10,
          sha256: "hash",
        },
      ],
    };
    expect(S.decodeUnknownSync(createUploadInputSchema)(upload).baseVersion).toBeUndefined();
    expect(
      S.decodeUnknownSync(createUploadInputSchema)({ ...upload, baseVersion: 1 }).baseVersion,
    ).toBe(1);
    for (const baseVersion of [0, -1, 1.5, "1"]) {
      expect(S.decodeUnknownResult(createUploadInputSchema)({ ...upload, baseVersion })._tag).toBe(
        "Failure",
      );
    }
  });
});

import { extensionManifest } from "@otter/core/extension-kit";
import { describe, expect, it } from "vite-plus/test";

import { manifest } from "../manifest.ts";
import { parseDelimited } from "../shared/table.ts";

const base = {
  id: "x",
  name: "X",
  description: "X.",
  apiVersion: 1,
  dataUse: "None.",
};

describe("modules in the manifest", () => {
  it("declares Drive", () => {
    expect(manifest.contributes.modules).toEqual([
      { id: "drive", title: "Drive", home: "mine", order: 30 },
    ]);
  });

  it("refuses ids the app's own spaces and routes take, and ones that aren't lowercase", () => {
    for (const id of ["calendar", "chats", "settings", "Drive", "invalid/route"])
      expect(() =>
        extensionManifest({
          otter: { ...base, contributes: { modules: [{ id, title: "T", home: "home" }] } },
        }),
      ).toThrow();
  });
});

describe("parseDelimited", () => {
  it("reads quoted cells, doubled quotes and CRLF", () => {
    expect(parseDelimited('a,"b, c"\r\n"say ""hi""",2\n', ",")).toEqual([
      ["a", "b, c"],
      ['say "hi"', "2"],
    ]);
  });

  it("stops at the row limit", () => {
    expect(parseDelimited("1\n2\n3\n", ",", 2)).toEqual([["1"], ["2"]]);
  });
});

import { expect, it } from "vite-plus/test";
import { folderName, labelDisplayName } from "./label-names.ts";

it("shows a folder's own name when it is named after a built-in property", () => {
  expect(labelDisplayName({ id: "constructor", name: "Mine", type: "system" })).toBe("Mine");
  expect(folderName("constructor", {} as Parameters<typeof folderName>[1])).toBeUndefined();
  expect(labelDisplayName({ id: "DRAFT", name: "x", type: "system" })).toBe("Drafts");
});

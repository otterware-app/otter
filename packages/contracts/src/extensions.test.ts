import { describe, expect, it } from "vite-plus/test";

import { extensionManifest } from "./extensions.ts";

const otter = {
  id: "accounting",
  name: "Accounting",
  description: "Books.",
  category: "integration",
  dataUse: "None.",
};

describe("extensionManifest", () => {
  it("reads a manifest without the optional fields as before", () => {
    expect(extensionManifest({ otter })).toEqual(otter);
  });

  it("reads kind, defaultEnabled, lab and entitlement", () => {
    const full = {
      ...otter,
      kind: "module",
      defaultEnabled: false,
      lab: "sidebar:compact-rail",
      entitlement: "accounting",
    };
    expect(extensionManifest({ otter: full })).toEqual(full);
  });

  it.each([
    { id: "../feature" },
    { kind: "widget" },
    { order: -1 },
    { category: "constructor" },
    { platforms: [] },
    { platforms: ["ios", "ios"] },
    { contributes: { workspaces: [{ id: "mail", title: "Mine" }] } },
    {
      contributes: {
        workspaces: [
          { id: "notes", title: "Notes" },
          { id: "notes", title: "Other" },
        ],
      },
    },
    { defaultEnabled: "no" },
    { lab: "not-a-flag" },
    { entitlement: " " },
  ])("refuses %o", (extra) => {
    expect(() => extensionManifest({ otter: { ...otter, ...extra } })).toThrow();
  });
});

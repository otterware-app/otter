import { describe, expect, it } from "vite-plus/test";

import { extensionManifest } from "./extensions.ts";

const otter = {
  id: "accounting",
  name: "Accounting",
  description: "Books.",
  apiVersion: 1,
  contributes: {},
  dataUse: "None.",
};

describe("extensionManifest", () => {
  it("reads a manifest without the optional fields as before", () => {
    expect(extensionManifest({ otter })).toEqual(otter);
  });

  it("reads defaultEnabled, lab and entitlement", () => {
    const full = {
      ...otter,
      contributes: {
        modules: [{ id: "books", title: "Books", home: "home" }],
        commands: [{ id: "search", title: "Find" }],
      },
      defaultEnabled: false,
      lab: "sidebar:compact-rail",
      entitlement: "accounting",
    };
    expect(extensionManifest({ otter: full })).toEqual(full);
  });

  it.each([
    { id: "../feature" },
    ...[
      "accounts",
      "integrations",
      "labs",
      "extensions",
      "modules",
      "keybindings",
      "appearance",
      "settings",
      "general",
    ].map((id) => ({
      contributes: { modules: [{ id, title: "Collision", home: "home" }] },
    })),
    { apiVersion: 2 },
    { kind: "module" },
    { contributes: { workspaces: [] } },
    { order: -1 },
    { category: "constructor" },
    { platforms: [] },
    { platforms: ["ios", "ios"] },
    { contributes: { modules: [{ id: "mail", title: "Mine", home: "home" }] } },
    {
      contributes: {
        modules: [
          { id: "notes", title: "Notes", home: "home" },
          { id: "notes", title: "Other", home: "home" },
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

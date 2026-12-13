import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ModuleManifest } from "@otter/contracts/modules";

const account = vi.hoisted(() => ({
  flags: {} as Record<string, boolean | string>,
  entitlements: new Set<string>(),
}));

vi.mock("../identity/otter-account.ts", () => ({ getOtterAccountFlags: () => account }));

const { followUiPreferences, getCoreLabValue, isUserModuleEnabled } = await import("./modules.ts");
const { claimPlatform, setPlatform } = await import("./platform.ts");
type Platform = import("./platform.ts").Platform;

beforeEach(() => {
  setPlatform({ releaseTrack: "stable" } as Platform);
  account.flags = {};
  account.entitlements = new Set();
});

describe("isUserModuleEnabled", () => {
  it("has the built-in modules on until the user turns one off", () => {
    expect(isUserModuleEnabled("mail")).toBe(true);
    expect(isUserModuleEnabled("calendar")).toBe(true);
    followUiPreferences({ "otter:modules": JSON.stringify({ calendar: false }) });
    expect(isUserModuleEnabled("calendar")).toBe(false);
    expect(isUserModuleEnabled("mail")).toBe(true);
  });

  it("keeps what otter:extensions:disabled turned off until otter:modules is written", () => {
    followUiPreferences({ "otter:extensions:disabled": JSON.stringify(["otter-drive"]) });
    expect(isUserModuleEnabled("drive")).toBe(false);
    expect(isUserModuleEnabled("otter-drive")).toBe(false);
    followUiPreferences({
      "otter:extensions:disabled": JSON.stringify(["otter-drive"]),
      "otter:modules": JSON.stringify({}),
    });
    expect(isUserModuleEnabled("drive")).toBe(true);
  });

  it("takes an unknown module's override, else on", () => {
    expect(isUserModuleEnabled("todoist")).toBe(true);
    followUiPreferences({ "otter:modules": JSON.stringify({ todoist: false }) });
    expect(isUserModuleEnabled("todoist")).toBe(false);
  });

  it("follows a manifest's default, lab and entitlement", () => {
    const base: ModuleManifest = { id: "accounting", title: "", description: "", home: "home" };
    expect(isUserModuleEnabled("accounting", { ...base, defaultEnabled: false })).toBe(false);
    followUiPreferences({ "otter:modules": JSON.stringify({ accounting: true }) });
    expect(isUserModuleEnabled("accounting", { ...base, defaultEnabled: false })).toBe(true);

    const gated = { ...base, lab: "sidebar:compact-rail" } as const;
    expect(isUserModuleEnabled("accounting", gated)).toBe(false);
    followUiPreferences({
      "otter:modules": JSON.stringify({ accounting: true }),
      "otter:labs": JSON.stringify({ "sidebar:compact-rail": true }),
    });
    expect(isUserModuleEnabled("accounting", gated)).toBe(true);

    const paid = { ...base, entitlement: "accounting" };
    expect(isUserModuleEnabled("accounting", paid)).toBe(false);
    account.entitlements = new Set(["accounting"]);
    expect(isUserModuleEnabled("accounting", paid)).toBe(true);
  });

  it("forgets module overrides when a host reopens with the same platform", () => {
    const host = {} as Platform;
    const close = claimPlatform(host);
    try {
      followUiPreferences({ "otter:modules": JSON.stringify({ mail: false }) });
      expect(isUserModuleEnabled("mail")).toBe(false);
    } finally {
      close();
    }
    const reopen = claimPlatform(host);
    try {
      expect(isUserModuleEnabled("mail")).toBe(true);
    } finally {
      reopen();
    }
  });

  it("keeps each platform's preferences its own", () => {
    followUiPreferences({ "otter:modules": JSON.stringify({ mail: false }) });
    expect(isUserModuleEnabled("mail")).toBe(false);
    setPlatform({} as Platform);
    expect(isUserModuleEnabled("mail")).toBe(true);
  });
});

describe("getCoreLabValue", () => {
  it("is the default, else the user's synced choice, else the account's override", () => {
    expect(getCoreLabValue("browser:new-tab-home")).toBe("pinned");
    followUiPreferences({ "otter:labs": JSON.stringify({ "browser:new-tab-home": "blank" }) });
    expect(getCoreLabValue("browser:new-tab-home")).toBe("blank");
    account.flags = { "browser:new-tab-home": "pinned" };
    expect(getCoreLabValue("browser:new-tab-home")).toBe("pinned");
  });

  it("ignores a choice that isn't one of the flag's values", () => {
    followUiPreferences({ "otter:labs": JSON.stringify({ "browser:new-tab-home": "nope" }) });
    expect(getCoreLabValue("browser:new-tab-home")).toBe("pinned");
    followUiPreferences({ "otter:labs": "not json" });
    expect(getCoreLabValue("sidebar:compact-rail")).toBe(false);
  });

  it("keeps a lab hidden on this track at its default", () => {
    const choices = { "otter:labs": JSON.stringify({ "labs:show-all-channels": true }) };
    followUiPreferences(choices);
    expect(getCoreLabValue("labs:show-all-channels")).toBe(false);
  });
});

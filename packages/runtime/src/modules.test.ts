import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ExtensionManifest } from "@otter/contracts/extensions";

const account = vi.hoisted(() => ({
  flags: {} as Record<string, boolean | string>,
  entitlements: new Set<string>(),
}));

vi.mock("./identity/otter-account.ts", () => ({ getOtterAccountFlags: () => account }));

const { followUiPreferences, getCoreLabValue, isUserExtensionEnabled } =
  await import("./modules.ts");
const { claimPlatform, setPlatform } = await import("./platform.ts");
type Platform = import("./platform.ts").Platform;

beforeEach(() => {
  setPlatform({ releaseTrack: "stable" } as Platform);
  account.flags = {};
  account.entitlements = new Set();
});

const drive: ExtensionManifest = {
  apiVersion: 1,
  id: "otter-drive",
  name: "Drive",
  description: "Save messages",
  dataUse: "Local fixture",
  contributes: { modules: [{ id: "drive", title: "Drive", home: "mine" }] },
};

describe("isUserExtensionEnabled", () => {
  it("uses the package choice independently of sidebar visibility", () => {
    const mail = {
      ...drive,
      id: "mail",
      contributes: { modules: [{ id: "mail", title: "Mail", home: "INBOX" }] },
    };
    followUiPreferences({
      "otter:modules": JSON.stringify({ mail: false, drive: false, "extension:otter-drive": true }),
    });
    expect(isUserExtensionEnabled(mail)).toBe(true);
    expect(isUserExtensionEnabled(drive)).toBe(true);
    followUiPreferences({
      "otter:modules": JSON.stringify({ drive: true, "extension:otter-drive": false }),
    });
    expect(isUserExtensionEnabled(drive)).toBe(false);
  });

  it("reads installed switches until the user chooses again", () => {
    followUiPreferences({ "otter:extensions:disabled": JSON.stringify(["otter-drive"]) });
    expect(isUserExtensionEnabled(drive)).toBe(false);
    followUiPreferences({
      "otter:extensions:disabled": JSON.stringify(["otter-drive"]),
      "otter:modules": JSON.stringify({}),
    });
    expect(isUserExtensionEnabled(drive)).toBe(true);
    followUiPreferences({ "otter:modules": JSON.stringify({ drive: false }) });
    expect(isUserExtensionEnabled(drive)).toBe(false);
  });

  it("honors package-level switches without a module", () => {
    const connector = { ...drive, id: "todoist", contributes: {} };
    expect(isUserExtensionEnabled(connector)).toBe(true);
    followUiPreferences({ "otter:modules": JSON.stringify({ todoist: false }) });
    expect(isUserExtensionEnabled(connector)).toBe(false);
    followUiPreferences({
      "otter:modules": JSON.stringify({ todoist: false, "extension:todoist": true }),
    });
    expect(isUserExtensionEnabled(connector)).toBe(true);
  });

  it("requires opt-in, an unlocked Lab and the account's entitlement together", () => {
    const optional: ExtensionManifest = {
      ...drive,
      id: "example",
      defaultEnabled: false,
      lab: "sidebar:compact-rail",
      entitlement: "paid",
    };
    expect(isUserExtensionEnabled(optional)).toBe(false);
    followUiPreferences({ "otter:modules": JSON.stringify({ drive: true }) });
    expect(isUserExtensionEnabled(optional)).toBe(false);
    followUiPreferences({
      "otter:modules": JSON.stringify({ drive: true }),
      "otter:labs": JSON.stringify({ "sidebar:compact-rail": true }),
    });
    expect(isUserExtensionEnabled(optional)).toBe(false);
    account.entitlements = new Set(["paid"]);
    expect(isUserExtensionEnabled(optional)).toBe(true);
    followUiPreferences({ "otter:labs": JSON.stringify({ "sidebar:compact-rail": true }) });
    expect(isUserExtensionEnabled(optional)).toBe(false);
  });

  it("forgets module overrides when a host reopens with the same platform", () => {
    const host = {} as Platform;
    const close = claimPlatform(host);
    try {
      followUiPreferences({ "otter:modules": JSON.stringify({ "extension:otter-drive": false }) });
      expect(isUserExtensionEnabled(drive)).toBe(false);
    } finally {
      close();
    }
    const reopen = claimPlatform(host);
    try {
      expect(isUserExtensionEnabled(drive)).toBe(true);
    } finally {
      reopen();
    }
  });

  it("keeps each platform's preferences its own", () => {
    followUiPreferences({ "otter:modules": JSON.stringify({ "extension:otter-drive": false }) });
    expect(isUserExtensionEnabled(drive)).toBe(false);
    setPlatform({} as Platform);
    expect(isUserExtensionEnabled(drive)).toBe(true);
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

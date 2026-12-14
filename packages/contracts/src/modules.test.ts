import { describe, expect, it } from "vite-plus/test";
import type { ExtensionManifest } from "./extensions.ts";

import {
  extensionModules,
  serializeModuleOverrides,
  resolveExtensionEnabled,
  resolveFeatureEnabled,
  type ModuleManifest,
  type ModuleResolution,
  parseModuleOverrides,
  resolveModuleVisible,
} from "./modules.ts";

const input: ModuleResolution = {
  overrides: {},
  labs: () => false,
  entitlements: new Set(),
};
const manifest: ExtensionManifest = {
  id: "sample",
  name: "Sample",
  apiVersion: 1,
  description: "Description",
  dataUse: "Local",
  contributes: {
    modules: [
      { id: "board", title: "Board", home: "today", order: 20 },
      { id: "notes", title: "Notes", description: "Read notes", home: "all", order: 10 },
    ],
    tools: [{ id: "list", title: "List" }],
  },
};

describe("module and package choices", () => {
  it("inherits package availability and keeps each module's route, order and description", () => {
    const modules = extensionModules({
      ...manifest,
      platforms: ["linux"],
      entitlement: "plan",
      lab: "modules:accounting",
    });
    expect(modules).toMatchObject([
      {
        id: "board",
        home: "today",
        order: 20,
        description: "Description",
        platforms: ["linux"],
        entitlement: "plan",
        lab: "modules:accounting",
      },
      {
        id: "notes",
        home: "all",
        order: 10,
        description: "Read notes",
        platforms: ["linux"],
        entitlement: "plan",
        lab: "modules:accounting",
      },
    ]);
  });

  it("keeps actions active after hiding every module, even with a matching package id", () => {
    const overridden = { ...input, overrides: { notes: false, board: false } };
    const pkg = { ...manifest, id: "notes" };
    expect(extensionModules(pkg).every((module) => !resolveModuleVisible(module, overridden))).toBe(
      true,
    );
    expect(resolveExtensionEnabled(pkg, overridden)).toBe(true);
    expect(
      resolveExtensionEnabled(pkg, { ...input, overrides: { "extension:notes": false } }),
    ).toBe(false);
  });

  it("requires the Lab, entitlement and user opt-in together before optional tools can run", () => {
    const pkg: ExtensionManifest = {
      ...manifest,
      id: "otter-accounting",
      lab: "modules:accounting",
      entitlement: "paid",
      defaultEnabled: false,
      contributes: { modules: [{ id: "accounting", title: "Accounting", home: "home" }] },
    };
    const unlocked = { ...input, labs: () => true, entitlements: new Set(["paid"]) };
    const selected = { ...unlocked, overrides: { accounting: true } };
    expect(resolveExtensionEnabled(pkg, unlocked)).toBe(false);
    expect(
      resolveExtensionEnabled(pkg, {
        ...unlocked,
        overrides: { "extension:otter-accounting": true },
      }),
    ).toBe(false);
    expect(resolveExtensionEnabled(pkg, { ...selected, labs: () => false })).toBe(false);
    expect(resolveExtensionEnabled(pkg, { ...selected, entitlements: new Set() })).toBe(false);
    expect(resolveExtensionEnabled(pkg, selected)).toBe(true);
    expect(
      resolveExtensionEnabled(pkg, {
        ...selected,
        overrides: { accounting: true, "extension:otter-accounting": false },
      }),
    ).toBe(false);
  });

  it("enables an opt-in package only while at least one of its modules is on", () => {
    const pkg = { ...manifest, defaultEnabled: false };
    expect(resolveExtensionEnabled(pkg, input)).toBe(false);
    expect(
      resolveExtensionEnabled(pkg, { ...input, overrides: { board: false, notes: true } }),
    ).toBe(true);
    expect(
      resolveExtensionEnabled(pkg, { ...input, overrides: { board: false, notes: false } }),
    ).toBe(false);
  });

  it("makes sidebar changes independent of the Drive extension after import", () => {
    const drive = { ...manifest, id: "otter-drive" };
    for (const old of [
      parseModuleOverrides(null, '["otter-drive"]'),
      parseModuleOverrides('{"drive":false}'),
    ]) {
      expect(resolveExtensionEnabled(drive, { ...input, overrides: old })).toBe(false);
      expect(resolveExtensionEnabled(drive, { ...input, overrides: { ...old, drive: true } })).toBe(
        false,
      );
    }
    const hidden = { drive: false };
    expect(resolveExtensionEnabled(drive, { ...input, overrides: hidden })).toBe(true);
    const restored = parseModuleOverrides(serializeModuleOverrides(hidden));
    expect(restored.drive).toBe(false);
    expect(resolveExtensionEnabled(drive, { ...input, overrides: restored })).toBe(true);
  });

  it("keeps previous connector and per-feature choices without disabling the owning packages", () => {
    const old = parseModuleOverrides(
      null,
      '["todoist","sign-in-codes","calendar-invites","translation"]',
    );
    expect(
      resolveExtensionEnabled({ ...manifest, id: "todoist" }, { ...input, overrides: old }),
    ).toBe(false);
    for (const id of ["sign-in-codes", "calendar-invites", "translation"]) {
      expect(resolveFeatureEnabled(id, old)).toBe(false);
      expect(resolveFeatureEnabled(id, { ...old, [`feature:${id}`]: true })).toBe(true);
    }
    expect(resolveFeatureEnabled("calendar", { calendar: false })).toBe(true);
    expect(resolveFeatureEnabled("drive", { drive: false, "feature:drive": false })).toBe(false);
    for (const id of ["mail", "calendar", "translation"])
      expect(resolveExtensionEnabled({ ...manifest, id }, { ...input, overrides: old })).toBe(true);
  });

  it("never treats inherited properties as choices", () => {
    expect(
      resolveModuleVisible(
        { id: "constructor", title: "Safe", description: "", home: "home", defaultEnabled: false },
        input,
      ),
    ).toBe(false);
    expect(resolveFeatureEnabled("constructor", {})).toBe(true);
  });
});

describe("parseModuleOverrides", () => {
  it("reads the stored overrides, skipping what isn't a boolean", () => {
    expect(parseModuleOverrides('{"drive":false,"mail":true,"x":"no"}')).toEqual({
      drive: false,
      "extension:otter-drive": false,
      mail: true,
    });
  });

  it("is empty for nothing or junk", () => {
    expect(parseModuleOverrides(null)).toEqual({});
    expect(parseModuleOverrides(undefined, null)).toEqual({});
    expect(parseModuleOverrides("{oops", "nope")).toEqual({});
    expect(parseModuleOverrides("[1]", '{"a":1}')).toEqual({});
  });

  it("keeps extensions turned off before modules off, Drive under its module id", () => {
    expect(parseModuleOverrides(null, '["otter-drive","todoist"]')).toEqual({
      "extension:otter-drive": false,
      drive: false,
      "extension:todoist": false,
    });
  });

  it("prefers current keys and drops the old names on the next write", () => {
    const old = JSON.stringify({
      "otter-drive": false,
      drive: false,
      "extension:otter-drive": true,
      todoist: false,
      "extension:todoist": true,
      "sign-in-codes": false,
      "feature:sign-in-codes": true,
      "calendar-invites": false,
      translation: false,
      "otter-accounting": true,
    });
    const normalized = parseModuleOverrides(old);
    expect(normalized).toEqual({
      drive: false,
      "extension:otter-drive": true,
      "extension:todoist": true,
      "feature:sign-in-codes": true,
      "feature:calendar-invites": false,
      "feature:translation": false,
    });
    expect(parseModuleOverrides(serializeModuleOverrides(normalized))).toEqual(normalized);
  });

  it("reads the old list only until overrides are first written", () => {
    expect(parseModuleOverrides("{}", '["otter-drive"]')).toEqual({});
    expect(parseModuleOverrides('{"drive":true}', '["otter-drive"]')).toEqual({ drive: true });
  });
});

describe("resolveModuleVisible", () => {
  const mail: ModuleManifest = { id: "mail", title: "Mail", description: "", home: "INBOX" };

  it("is the manifest's default without a choice", () => {
    expect(resolveModuleVisible(mail, input)).toBe(true);
    expect(resolveModuleVisible({ ...mail, defaultEnabled: false }, input)).toBe(false);
  });

  it("is the user's choice", () => {
    expect(resolveModuleVisible(mail, { ...input, overrides: { mail: false } })).toBe(false);
    expect(
      resolveModuleVisible(
        { ...mail, defaultEnabled: false },
        { ...input, overrides: { mail: true } },
      ),
    ).toBe(true);
  });

  it("can't be turned off when it isn't toggleable", () => {
    expect(
      resolveModuleVisible(
        { ...mail, toggleable: false },
        { ...input, overrides: { mail: false } },
      ),
    ).toBe(true);
  });

  it("needs its lab on", () => {
    const gated: ModuleManifest = { ...mail, lab: "sidebar:compact-rail", toggleable: false };
    expect(resolveModuleVisible(gated, input)).toBe(false);
    expect(resolveModuleVisible(gated, { ...input, labs: () => true })).toBe(true);
  });

  it("needs its entitlement, whatever else says", () => {
    const paid: ModuleManifest = { ...mail, entitlement: "accounting", toggleable: false };
    expect(resolveModuleVisible(paid, { ...input, labs: () => true })).toBe(false);
    expect(resolveModuleVisible(paid, { ...input, entitlements: new Set(["accounting"]) })).toBe(
      true,
    );
    expect(
      resolveModuleVisible(
        { ...paid, toggleable: true },
        { ...input, entitlements: new Set(["accounting"]), overrides: { mail: false } },
      ),
    ).toBe(false);
  });
});

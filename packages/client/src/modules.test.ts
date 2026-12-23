import { testPort } from "./testing.ts";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { ModuleManifest } from "@otter/contracts/modules";

const storage = new Map<string, string>();
const invoke = vi.fn(() => Promise.resolve());

async function load() {
  vi.resetModules();
  const { setHost } = await import("./host.ts");
  setHost({
    storage: {
      get: (key) => storage.get(key) ?? null,
      set: (key, value) => void storage.set(key, value),
    },
    focused: () => true,
    onFocusChange: () => () => {},
    onLeave: () => () => {},
    notice: () => () => {},
    agentMark: () => undefined,
  });
  return {
    ...(await import("./preferences.ts")),
    ...(await import("./flags.ts")),
    ...(await import("./modules.ts")),
  };
}

const drive: ModuleManifest = { id: "drive", title: "Drive", description: "", home: "mine" };
const mail: ModuleManifest = { id: "mail", title: "Mail", description: "", home: "INBOX" };

beforeEach(() => {
  storage.clear();
  invoke.mockClear();
  (globalThis as { desktopBridge?: unknown }).desktopBridge = {
    rpc: testPort(invoke),
    on: () => () => {},
  };
});

it("shows modules by default", async () => {
  const { getModuleOverrides, isModuleVisible } = await load();
  expect(getModuleOverrides()).toEqual({});
  for (const m of [mail, drive]) expect(isModuleVisible(m)).toBe(true);
});

it("keeps local installations out of synced sidebar choices", async () => {
  const {
    setModuleVisible,
    setExtensionEnabled,
    setFeatureEnabled,
    resetModuleVisible,
    getModuleOverrides,
  } = await load();
  setModuleVisible("ext-company--notes--board", false);
  setExtensionEnabled("company.notes", false);
  setFeatureEnabled("company.notes", false);
  resetModuleVisible("ext-company--notes--board");
  expect(invoke).not.toHaveBeenCalled();
  storage.set(
    "otter:modules",
    '{"ext-company--notes--board":false,"extension:company.notes":false}',
  );
  expect(getModuleOverrides()).toEqual({});
  setModuleVisible("mail", false);
  expect(invoke).toHaveBeenCalledWith("preferences:setUi", {
    key: "otter:modules",
    value: '{"mail":false}',
  });
});

it("turns a module off and back, synced in otter:modules", async () => {
  const { getModuleOverrides, isModuleVisible, resetModuleVisible, setModuleVisible } =
    await load();
  setModuleVisible("drive", false);
  expect(isModuleVisible(drive)).toBe(false);
  expect(isModuleVisible(mail)).toBe(true);
  expect(invoke).toHaveBeenCalledWith("preferences:setUi", {
    key: "otter:modules",
    value: '{"drive":false,"extension:otter-drive":true}',
  });
  const read = getModuleOverrides();
  expect(getModuleOverrides()).toBe(read);
  resetModuleVisible("drive");
  expect(isModuleVisible(drive)).toBe(true);
  expect(JSON.parse(storage.get("otter:modules")!)).toEqual({ "extension:otter-drive": true });
});

it("keeps Drive off for someone who turned its extension off, until they choose again", async () => {
  storage.set("otter:extensions:disabled", '["otter-drive"]');
  const {
    isModuleVisible,
    resetModuleVisible,
    setModuleVisible,
    getModuleOverrides,
    setExtensionEnabled,
  } = await load();
  expect(isModuleVisible(drive)).toBe(false);
  setModuleVisible("mail", true);
  expect(JSON.parse(storage.get("otter:modules")!)).toEqual({
    "extension:otter-drive": false,
    drive: false,
    mail: true,
  });
  resetModuleVisible("drive");
  expect(isModuleVisible(drive)).toBe(true);
  expect(getModuleOverrides()["extension:otter-drive"]).toBe(false);
  setExtensionEnabled("otter-drive", true);
  expect(getModuleOverrides()["extension:otter-drive"]).toBe(true);
});

it("gates a module on its lab and entitlement", async () => {
  const { isModuleVisible, setAccountFlags, setLab, setModuleVisible } = await load();
  const accounting: ModuleManifest = {
    id: "accounting",
    title: "Accounting",
    description: "",
    home: "home",
    defaultEnabled: false,
    lab: "sidebar:compact-rail",
    entitlement: "accounting",
  };
  setModuleVisible("accounting", true);
  expect(isModuleVisible(accounting)).toBe(false);
  setLab("sidebar:compact-rail", true);
  expect(isModuleVisible(accounting)).toBe(false);
  setAccountFlags(undefined, ["accounting"]);
  expect(isModuleVisible(accounting)).toBe(true);
});

it("hears another device turn a module off", async () => {
  const { isModuleVisible, onSyncedPreferenceChange, syncedPreferenceChanged } = await load();
  const heard = vi.fn();
  onSyncedPreferenceChange(heard);
  storage.set("otter:modules", '{"mail":false}');
  syncedPreferenceChanged("otter:modules");
  expect(heard).toHaveBeenCalledWith("otter:modules");
  expect(isModuleVisible(mail)).toBe(false);
});

it("syncs visibility, package activation and feature overrides as separate choices", async () => {
  const {
    getModuleOverrides,
    setModuleVisible,
    setFeatureEnabled,
    setExtensionEnabled,
    subscribeModulePreferences,
  } = await load();
  const heard = vi.fn();
  const unsubscribe = subscribeModulePreferences(heard);
  setModuleVisible("mail", false);
  setExtensionEnabled("mail", true);
  setFeatureEnabled("sign-in-codes", false);
  expect(getModuleOverrides()).toEqual({
    mail: false,
    "extension:mail": true,
    "feature:sign-in-codes": false,
  });
  expect(heard).toHaveBeenCalledTimes(3);
  unsubscribe();
  setModuleVisible("mail", true);
  expect(heard).toHaveBeenCalledTimes(3);
});

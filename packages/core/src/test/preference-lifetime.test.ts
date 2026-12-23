import { answering } from "@otter/runtime/testing";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { keybindings, preferences, settingsApi } from "@otter/runtime/preferences/operations";
import {
  followPreferences,
  readUiPreferences,
  onUiPreferencesChanged,
  selectPreferences,
} from "@otter/runtime/preferences/preferences";
import { onSettingsChanged } from "@otter/runtime/preferences/settings-store";
import { openPreferences } from "@otter/runtime/preferences/start";
import { bindAccountEvents } from "@otter/runtime/account-copy";
import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/test-host";
import { gate } from "@otter/runtime/testing";

const account = vi.hoisted(() => ({
  user: { id: "a" } as { id: string } | null,
  prefs: new Map<string, unknown>(),
  canImport: true,
  sync: vi.fn(async () => {}),
  mutate: vi.fn(async (changes: { name: string; value: unknown }[]) => {
    for (const { name, value } of changes) account.prefs.set("pref/" + name, value);
  }),
}));
vi.mock("@otter/runtime/identity/otter-account", () => ({
  getOtterUser: () => account.user,
  onOtterAccountChange: () => () => {},
}));
vi.mock("@otter/runtime/identity/account-sync", () => ({
  canImportLocalPreferences: Effect.sync(() => account.canImport),
  syncAccountData: answering(account.sync),
  mutate: answering(account.mutate),
  entry: (key: string) => Effect.sync(() => account.prefs.get(key)),
  entries: (prefix: string) =>
    Effect.sync(() =>
      Array.from(account.prefs, ([key, value]) => ({ key, value })).filter(({ key }) =>
        key.startsWith(prefix),
      ),
    ),
}));
vi.mock("@otter/runtime/modules", () => ({ runs: () => false, followUiPreferences: vi.fn() }));
vi.mock("@otter/extension-mail/core/sync/mail-sync", () => ({
  followMailboxArrangement: vi.fn(() => Effect.void),
}));

function fixture() {
  const files = new Map<string, string>();
  const content = (data: Uint8Array | string) =>
    typeof data === "string" ? data : new TextDecoder().decode(data);
  const broadcast = vi.fn();
  const read = vi.fn(async (file: string) =>
    files.has(file) ? new TextEncoder().encode(files.get(file)) : null,
  );
  const write = vi.fn(async (file: string, data: Uint8Array | string) => {
    files.set(file, content(data));
  });
  setTestHost({
    relaySession: "cookie",
    files: { read, write, remove: async (file: string) => void files.delete(file) },
    broadcast,
    log: vi.fn(),
  } as unknown as Platform);
  const pause = (file: string) => {
    const started = gate(),
      release = gate();
    let paused = false;
    write.mockImplementation(async (name, data) => {
      if (!paused && name === file) {
        paused = true;
        started.resolve();
        await release.promise;
      }
      files.set(name, content(data));
    });
    return { started: started.promise, release: release.resolve };
  };
  const pauseRead = () => {
    const started = gate(),
      release = gate();
    read.mockImplementationOnce(async (name) => {
      started.resolve();
      const saved = files.get(name);
      await release.promise;
      return saved ? new TextEncoder().encode(saved) : null;
    });
    return { started: started.promise, release: release.resolve };
  };
  return { files, write, broadcast, pause, pauseRead };
}
const rules = (command: string) => [{ key: "mod+e", command }];
const syncSetting = () => settingsApi.set({ notificationsMode: "off" });
const uiKey = "otter:theme";
const saveUi = () => preferences.setUi({ key: uiKey, value: "dark" });
const saveKeys = (command: string) => keybindings.write({ rules: rules(command) });
const readUi = () => Effect.runPromise(readUiPreferences());
const readSettings = () => Effect.runPromise(settingsApi.get());
const readKeys = () => Effect.runPromise(keybindings.read());

let host: ReturnType<typeof fixture>;
let scope: Scope.Closeable;
beforeEach(async () => {
  account.user = { id: "a" };
  account.prefs.clear();
  account.canImport = true;
  account.sync.mockClear();
  account.mutate.mockClear();
  host = fixture();
  bindAccountEvents("copy-a");
  scope = Scope.makeUnsafe();
  const api = await Effect.runPromise(openPreferences);
  await Effect.runPromise(Scope.provide(api.follow, scope));
});
afterEach(async () => {
  await Effect.runPromise(Scope.close(scope, Exit.void));
});

const writes = [
  { file: "settings.json", action: syncSetting },
  { file: "ui-preferences.json", action: saveUi },
  { file: "keybindings.json", action: () => saveKeys("old") },
];
it.each(writes)(
  "never commits a stale $file choice or publishes it to a new login",
  async ({ file, action }) => {
    account.user = null;
    bindAccountEvents();
    const waiting = host.pause(file);
    const result = Effect.runPromiseExit(action() as Effect.Effect<unknown, Error>);
    await waiting.started;
    account.user = { id: "b" };
    bindAccountEvents("copy-b");
    waiting.release();
    await result;
    await Effect.runPromise(Effect.yieldNow);
    expect(account.mutate).not.toHaveBeenCalled();
    expect(host.broadcast).not.toHaveBeenCalled();
    expect((await readSettings()).notificationsMode).toBe("inbox");
    expect(await readUi()).toEqual({});
    expect(await readKeys()).toEqual({ rules: null });
    await Effect.runPromise(followPreferences);
    expect(account.prefs.get("pref/" + uiKey)).toBeUndefined();
    expect(account.prefs.get("pref/keybindings")).toBeUndefined();
    expect(account.prefs.get("pref/settings:notificationsMode")).toBe("inbox");
  },
);

it("keeps a local-only setting on this device even across sign-out", async () => {
  const waiting = host.pause("settings.json");
  const result = Effect.runPromise(settingsApi.set({ launchAtLogin: false }));
  await waiting.started;
  account.user = null;
  waiting.release();
  expect((await result).launchAtLogin).toBe(false);
  expect((await readSettings()).launchAtLogin).toBe(false);
  expect(account.prefs.size).toBe(0);
});

it("uses the login lifetime even when a 401 is followed by the same account", async () => {
  const waiting = host.pauseRead();
  const result = Effect.runPromiseExit(followPreferences);
  await waiting.started;
  bindAccountEvents("copy-a", false);
  bindAccountEvents("copy-a");
  waiting.release();
  await result;
  expect(account.mutate).not.toHaveBeenCalled();
  expect(host.broadcast).not.toHaveBeenCalled();
  expect(await readUi()).toEqual({});
});

it("keeps a later keybinding write after a slower earlier command", async () => {
  account.user = null;
  bindAccountEvents();
  const waiting = host.pause("keybindings.json");
  const first = Effect.runPromise(saveKeys("first"));
  await waiting.started;
  const second = Effect.runPromise(saveKeys("second"));
  await Effect.runPromise(Effect.yieldNow);
  const started = host.write.mock.calls.length;
  waiting.release();
  await Promise.all([first, second]);
  expect(started).toBe(1);
  expect(await readKeys()).toEqual({ rules: rules("second") });
  expect(JSON.parse(host.files.get("keybindings.json")!)).toEqual(rules("second"));
  expect(account.mutate).not.toHaveBeenCalled();
});

it.each(writes)(
  "rolls back a stale $file write before the next owner saves",
  async ({ file, action }) => {
    account.user = null;
    bindAccountEvents();
    const waiting = host.pause(file);
    const stale = Effect.runPromiseExit(action() as Effect.Effect<unknown, Error>);
    await waiting.started;
    bindAccountEvents("copy-a");
    bindAccountEvents();
    const next =
      file === "settings.json"
        ? settingsApi.set({ notificationsMode: "all" })
        : file === "ui-preferences.json"
          ? preferences.setUi({ key: uiKey, value: "latest" })
          : saveKeys("latest");
    const saved = Effect.runPromise(next as Effect.Effect<unknown, Error>);
    waiting.release();
    expect(Exit.isFailure(await stale)).toBe(true);
    await saved;
    const stored = JSON.parse(host.files.get(file)!);
    if (file === "settings.json") expect(stored.notificationsMode).toBe("all");
    else if (file === "ui-preferences.json") expect(stored[uiKey]).toBe("latest");
    else expect(stored).toEqual(rules("latest"));
    expect(account.mutate).not.toHaveBeenCalled();
  },
);

it("clears the previous account's choices before the standalone shortcuts finish loading", async () => {
  await Effect.runPromise(saveUi());
  await Effect.runPromise(syncSetting());
  host.broadcast.mockClear();
  account.user = null;
  bindAccountEvents();
  const waiting = host.pauseRead();
  const selecting = Effect.runPromise(selectPreferences);
  await waiting.started;
  try {
    expect(host.broadcast).toHaveBeenCalledWith("preferences:uiChanged", {});
    expect(host.broadcast).toHaveBeenCalledWith(
      "settings:changed",
      expect.objectContaining({ notificationsMode: "inbox" }),
    );
  } finally {
    waiting.release();
    await selecting;
  }
});

it("prefers account shortcuts arriving during a slow installed-file read", async () => {
  host.files.set("keybindings.json", JSON.stringify(rules("installed")));
  const waiting = host.pauseRead();
  const pending = readKeys();
  await waiting.started;
  account.prefs.set("pref/keybindings", rules("newer"));
  waiting.release();
  expect(await pending).toEqual({ rules: rules("newer") });
});

it("lets a choice made during account sync win over the older keybindings", async () => {
  host.files.set("keybindings.json", JSON.stringify(rules("old")));
  const waiting = host.pauseRead();
  const following = Effect.runPromise(followPreferences);
  await waiting.started;
  const local = Effect.runPromise(saveKeys("local"));
  await Effect.runPromise(Effect.yieldNow);
  waiting.release();
  await Promise.all([following, local]);
  expect(await readKeys()).toEqual({ rules: rules("local") });
  expect(account.prefs.get("pref/keybindings")).toEqual(rules("local"));
});

it("rejects initial cookie sync when another account has replaced the requester", async () => {
  const started = gate(),
    release = gate();
  account.sync.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
  });
  const result = Effect.runPromiseExit(preferences.getUi({ initialize: true }));
  await started.promise;
  account.user = { id: "b" };
  account.prefs.set("pref/" + uiKey, "other");
  release.resolve();
  expect(Exit.isFailure(await result)).toBe(true);
  expect(host.broadcast).not.toHaveBeenCalled();
  expect(account.mutate).not.toHaveBeenCalled();
});

it("never delivers the new backend's events to old host listeners", async () => {
  const settings = vi.fn(),
    ui = vi.fn();
  const offSettings = onSettingsChanged(settings),
    offUi = onUiPreferencesChanged(ui);
  try {
    fixture();
    await Effect.runPromise(syncSetting());
    await Effect.runPromise(saveUi());
    expect(settings).not.toHaveBeenCalled();
    expect(ui).not.toHaveBeenCalled();
  } finally {
    offSettings();
    offUi();
  }
});

it("doesn't serialize a new backend's UI writes behind the old backend", async () => {
  account.user = null;
  bindAccountEvents();
  const waiting = host.pause("ui-preferences.json");
  const prior = Effect.runPromiseExit(saveUi());
  await waiting.started;
  const next = fixture();
  const current = Effect.runPromise(saveUi());
  await new Promise<void>((done) => setImmediate(done));
  const wroteBeforeRelease = next.write.mock.calls.length;
  waiting.release();
  await Promise.all([prior, current]);
  expect(wroteBeforeRelease).toBe(1);
  expect(next.write).toHaveBeenCalledOnce();
});

it.each(writes)(
  "drops a remote $file update if its session expires while loading the device profile",
  async ({ file }) => {
    const [name, value] =
      file === "ui-preferences.json"
        ? [uiKey, "dark"]
        : file === "settings.json"
          ? ["settings:notificationsMode", "off"]
          : ["keybindings", rules("remote")];
    const waiting = host.pauseRead();
    const applying = Effect.runPromise(followPreferences);
    await waiting.started;
    account.prefs.set("pref/" + name, value);
    account.user = null;
    bindAccountEvents("copy-a", false);
    waiting.release();
    await applying;
    expect(host.broadcast).not.toHaveBeenCalled();
    expect(account.mutate).not.toHaveBeenCalled();
    expect((await readSettings()).notificationsMode).toBe("inbox");
    expect(await readUi()).toEqual({});
    expect(await readKeys()).toEqual({ rules: null });
  },
);

it("restores even a custom keybindings file before a new account reads it", async () => {
  account.user = null;
  bindAccountEvents();
  const original = '[{"key":"mod+t","command":"local","notes":"keep"}]';
  host.files.set("keybindings.json", original);
  const waiting = host.pause("keybindings.json");
  const pending = Effect.runPromiseExit(saveKeys("old"));
  await waiting.started;
  account.user = { id: "b" };
  bindAccountEvents("copy-b");
  const next = readKeys();
  waiting.release();
  await pending;
  expect(await next).toEqual({ rules: [{ key: "mod+t", command: "local" }] });
  expect(host.files.get("keybindings.json")).toBe(original);
});

it("doesn't queue signed-out choices in an ownerless account store", async () => {
  account.user = null;
  bindAccountEvents();
  await Effect.runPromise(syncSetting());
  await Effect.runPromise(saveUi());
  await Effect.runPromise(saveKeys("local"));
  await Effect.runPromise(Effect.yieldNow);
  expect(account.mutate).not.toHaveBeenCalled();
  expect((await readSettings()).notificationsMode).toBe("off");
  expect((await readUi())[uiKey]).toBe("dark");
  expect(await readKeys()).toEqual({ rules: rules("local") });
});

it("a blocked account follow can't hold up the next backend", async () => {
  account.prefs.set("pref/" + uiKey, "old");
  const waiting = host.pauseRead();
  const first = Effect.runPromise(followPreferences);
  await waiting.started;
  const next = fixture();
  account.user = { id: "b" };
  bindAccountEvents("copy-b");
  account.prefs.clear();
  await Effect.runPromise(openPreferences);
  account.prefs.set("pref/" + uiKey, "new");
  const following = Effect.runPromise(followPreferences);
  await new Promise<void>((done) => setImmediate(done));
  const publishedBeforeRelease = next.broadcast.mock.calls.length;
  waiting.release();
  await Promise.all([first, following]);
  expect(publishedBeforeRelease).toBe(1);
  expect((await readUi())[uiKey]).toBe("new");
  expect(next.broadcast).toHaveBeenCalledExactlyOnceWith(
    "preferences:uiChanged",
    expect.objectContaining({
      [uiKey]: "new",
    }),
  );
});

import { UI_PREFERENCE_FIELDS as fields } from "@otter/contracts/operations";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const storage = new Map<string, string>();
const invoke = vi.fn();
const events = new Map<string, (payload: unknown) => void>();
const on = (name: string, receive: (payload: unknown) => void) => {
  events.set(name, receive);
  return () => events.delete(name);
};

type Preferences = typeof import("./preferences.ts");

async function load(): Promise<Preferences> {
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
  return import("./preferences.ts");
}

beforeEach(() => {
  storage.clear();
  events.clear();
  invoke.mockReset();
  (globalThis as { desktopBridge?: unknown }).desktopBridge = { invoke, on };
});

function saved() {
  let resolve!: (value: Record<string, string>) => void;
  invoke.mockReturnValue(
    new Promise<Record<string, string>>((done) => {
      resolve = done;
    }),
  );
  return resolve;
}

it("waits for saved appearance before returning startup and reuses that snapshot", async () => {
  const resolve = saved();
  const { loadSyncedPreferences, onSyncedPreferenceArrival, startSyncedPreferences } = await load();
  const arrived: [string, string][] = [];
  onSyncedPreferenceArrival((key, value) => arrived.push([key, value]));
  let ready = false;
  const loading = loadSyncedPreferences(true).then(() => {
    ready = true;
  });
  await Promise.resolve();
  expect(ready).toBe(false);
  resolve({ "otter:theme-source": "dark", "otter:theme:dark": "grove" });
  await loading;
  expect(storage.get("otter:theme-source")).toBe("dark");
  expect(storage.get("otter:theme:dark")).toBe("grove");
  expect(arrived).toEqual([
    ["otter:theme-source", "dark"],
    ["otter:theme:dark", "grove"],
  ]);
  startSyncedPreferences();
  expect(invoke).toHaveBeenCalledExactlyOnceWith("preferences:getUi", { initialize: true });
});

it("does not overwrite a choice made while the initial snapshot is loading", async () => {
  const resolve = saved();
  const { loadSyncedPreferences, setSyncedPreference } = await load();
  const loading = loadSyncedPreferences();
  setSyncedPreference("otter:theme:dark", "ocean");
  resolve({ "otter:theme:dark": "grove" });
  await loading;
  expect(storage.get("otter:theme:dark")).toBe("ocean");
});

it("tells listeners of a choice made here, in another window or on another device", async () => {
  const resolve = saved();
  const {
    loadSyncedPreferences,
    onSyncedPreferenceChange,
    setSyncedPreference,
    syncedPreferenceChanged,
  } = await load();
  const changed: string[] = [];
  onSyncedPreferenceChange((key) => changed.push(key));
  setSyncedPreference("otter:contrast", "60");
  storage.set("mail:sidebar", "{}");
  syncedPreferenceChanged("mail:sidebar");
  syncedPreferenceChanged("search:recent");
  const loading = loadSyncedPreferences();
  resolve({ "otter:reading-width": "wide", "mail:sidebar": "{}" });
  await loading;
  expect(changed).toEqual(["otter:contrast", "mail:sidebar", "otter:reading-width"]);
  expect(invoke).toHaveBeenCalledWith("preferences:setUi", { key: "otter:contrast", value: "60" });
});

const favorite = "assistant:favorite-models";
const hidden = "assistant:hidden-models";
const owned = (owner: string, values: Record<string, string> = {}) => ({
  [fields.owner]: owner,
  ...values,
});
const personal = {
  [favorite]: '["first:private"]',
  [hidden]: '["first:hidden"]',
  "mail:mailboxes": '{"off":["a@example.test"]}',
  "mail:custom-mailboxes": '[{"name":"Private"}]',
  "mail:alias-mail-apart": '["a@example.test"]',
  "mail:sidebar": '{"own":{"a@example.test":{}}}',
  "calendar:default-calendar": "a@example.test",
  "calendar:teams": '[{"members":[{"email":"a@example.test"}]}]',
  "calendar:colors": '{"a@example.test":"red"}',
  "calendar:shown": '{"a@example.test":false}',
  "calendar:off": '["a@example.test"]',
  "calendar:meetings-by-default": '["a@example.test"]',
  "otter:themes:v1": '[{"label":"Private"}]',
};
const account = (owner?: string, signedIn = !!owner) =>
  events.get("otter:state")!({ user: signedIn ? { id: owner } : null, accountDataId: owner });
const arrived = (ui: Record<string, string>) => events.get("preferences:uiChanged")!(ui);
const writes = () => invoke.mock.calls.filter(([name]) => name === "preferences:setUi");

function deferred<A>() {
  let resolve!: (value: A) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<A>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

it("adopts an installed renderer's choices only as missing values for its original account", async () => {
  storage.set(favorite, personal[favorite]);
  storage.set("otter:labs:local", "device");
  storage.set("otter:contrast", "70");
  invoke.mockResolvedValueOnce(owned("a", { "otter:contrast": "90" })).mockResolvedValue(undefined);
  const prefs = await load();
  await prefs.loadSyncedPreferences();
  expect(writes()).toEqual([
    [
      "preferences:setUi",
      {
        key: favorite,
        value: personal[favorite],
        owner: "a",
        missing: true,
      },
    ],
  ]);
  expect(prefs.getSyncedPreference("otter:contrast")).toBe("90");
  expect(storage.get("otter:labs:local")).toBe("device");
});

it("keeps a saved choice arriving while a missing-only import is pending", async () => {
  const saving = deferred<void>();
  storage.set(favorite, personal[favorite]);
  invoke.mockResolvedValueOnce(owned("a")).mockReturnValueOnce(saving.promise);
  const prefs = await load();
  await prefs.loadSyncedPreferences();
  arrived(owned("a", { [favorite]: '["a:newer"]' }));
  saving.resolve();
  await saving.promise;
  expect(prefs.getSyncedPreference(favorite)).toBe('["a:newer"]');
  expect(writes()).toHaveLength(1);
});

it("doesn't save an unverified profile while its owner is still loading", async () => {
  const loading = deferred<Record<string, string>>();
  storage.set(favorite, personal[favorite]);
  invoke.mockReturnValueOnce(loading.promise);
  const prefs = await load();
  const pending = prefs.loadSyncedPreferences();
  expect(prefs.getSyncedPreference(favorite)).toBeNull();
  prefs.setSyncedPreference(favorite, personal[favorite]);
  expect(writes()).toEqual([]);
  loading.resolve(owned("b", { [fields.canImport]: "false" }));
  await pending;
  expect(prefs.getSyncedPreference(favorite)).toBeNull();
  expect(writes()).toEqual([]);
});

it("never offers an unclaimed renderer profile to an account after the original copy was discarded", async () => {
  for (const [key, value] of Object.entries(personal)) storage.set(key, value);
  storage.set("otter:labs:local", "device");
  invoke.mockResolvedValue(owned("b", { [fields.canImport]: "false" }));
  const prefs = await load();
  await prefs.loadSyncedPreferences();
  expect(writes()).toEqual([]);
  for (const key of Object.keys(personal)) expect(storage.get(key)).toBe("");
  expect(storage.get("otter:labs:local")).toBe("device");
});

it("resets the model picker's cache and the Mail and Calendar mirrors on account change", async () => {
  invoke.mockResolvedValueOnce(owned("a", personal)).mockResolvedValue(undefined);
  const prefs = await load();
  const models = await import("./agents/model-prefs.ts");
  const changed: string[] = [];
  prefs.onSyncedPreferenceArrival((key) => changed.push(key));
  await prefs.loadSyncedPreferences();
  models.toggleFavorite("first:extra");
  models.setHidden("first:another", true);
  expect(JSON.parse(storage.get(favorite)!)).toContain("first:private");
  changed.length = 0;
  invoke.mockResolvedValueOnce(owned("b"));
  account("b");
  expect(prefs.getSyncedPreference(favorite)).toBeNull();
  expect(prefs.getSyncedPreference(hidden)).toBeNull();
  await prefs.loadSyncedPreferences();
  expect(writes()).toHaveLength(2);
  for (const key of Object.keys(personal)) {
    expect(storage.get(key)).toBe("");
    expect(changed).toContain(key);
  }
  models.toggleFavorite("second:favorite");
  models.setHidden("second:hidden", true);
  expect(writes().slice(2)).toEqual([
    ["preferences:setUi", { key: favorite, value: '["second:favorite"]', owner: "b" }],
    ["preferences:setUi", { key: hidden, value: '["second:hidden"]', owner: "b" }],
  ]);
});

it("doesn't recycle a previous account's profile across a renderer restart", async () => {
  invoke.mockResolvedValueOnce(owned("a", personal)).mockResolvedValueOnce(owned("b"));
  await (await load()).loadSyncedPreferences();
  const fresh = await load();
  expect(fresh.getSyncedPreference(favorite)).toBeNull();
  await fresh.loadSyncedPreferences();
  expect(fresh.getSyncedPreference(favorite)).toBeNull();
  expect(writes()).toEqual([]);
});

it("invalidates readers even when another window has already switched the storage mirror", async () => {
  invoke.mockResolvedValueOnce(owned("a", personal)).mockResolvedValueOnce(owned("b"));
  const prefs = await load();
  await prefs.loadSyncedPreferences();
  const changed = vi.fn();
  prefs.onSyncedPreferenceChange(changed);
  storage.clear();
  storage.set("otter:preferences-owner", "b");
  prefs.setSyncedPreference(favorite, personal[favorite]);
  account("b");
  await prefs.loadSyncedPreferences();
  expect(changed).toHaveBeenCalledWith(favorite);
  expect(changed).toHaveBeenCalledWith(hidden);
  expect(prefs.getSyncedPreference(favorite)).toBeNull();
  expect(writes()).toEqual([]);
});

it("keeps an arrival between the account event and the first snapshot on an empty device", async () => {
  const old = deferred<Record<string, string>>();
  const initial = deferred<Record<string, string>>();
  invoke.mockReturnValueOnce(old.promise).mockReturnValueOnce(initial.promise);
  const prefs = await load();
  const pending = prefs.loadSyncedPreferences();
  account("b");
  arrived(owned("b", { [favorite]: '["b:new"]' }));
  initial.resolve(owned("b", { [favorite]: "[]" }));
  await prefs.loadSyncedPreferences();
  old.resolve(owned("a", personal));
  await pending;
  expect(prefs.getSyncedPreference(favorite)).toBe('["b:new"]');
  expect(writes()).toEqual([]);
});

it("ignores an old startup reply and late snapshots from a superseded account", async () => {
  const prior = deferred<Record<string, string>>();
  invoke
    .mockReturnValueOnce(prior.promise)
    .mockResolvedValueOnce(owned("b", { [favorite]: '["b:default"]' }));
  const prefs = await load();
  const pending = prefs.loadSyncedPreferences(true);
  account("b");
  await prefs.loadSyncedPreferences();
  prior.resolve(owned("a", personal));
  await pending;
  arrived(owned("a", personal));
  expect(prefs.getSyncedPreference(favorite)).toBe('["b:default"]');
  expect(prefs.getSyncedPreference("calendar:teams")).toBeNull();
  expect(writes()).toEqual([]);
});

it("keeps the first browser render waiting for the current account's palette", async () => {
  const old = deferred<Record<string, string>>();
  const active = deferred<Record<string, string>>();
  invoke.mockReturnValueOnce(old.promise).mockReturnValueOnce(active.promise);
  const prefs = await load();
  const ready = vi.fn();
  const starting = prefs.loadSyncedPreferences(true).then(ready);
  account("b");
  expect(invoke).toHaveBeenLastCalledWith("preferences:getUi", { initialize: true });
  old.resolve(owned("a", { "otter:theme:dark": "grove" }));
  await new Promise<void>((done) => setTimeout(done, 0));
  expect(ready).not.toHaveBeenCalled();
  active.resolve(owned("b", { "otter:theme:dark": "ocean" }));
  await starting;
  expect(prefs.getSyncedPreference("otter:theme:dark")).toBe("ocean");
});

it("restores the same account after expiry and ignores a late signed-out snapshot", async () => {
  const expired = deferred<Record<string, string>>();
  invoke
    .mockResolvedValueOnce(owned("a", personal))
    .mockReturnValueOnce(expired.promise)
    .mockResolvedValueOnce(owned("a", personal));
  const prefs = await load();
  await prefs.loadSyncedPreferences();
  account("a", false);
  const paused = prefs.loadSyncedPreferences();
  expect(prefs.getSyncedPreference(favorite)).toBeNull();
  account("a");
  await prefs.loadSyncedPreferences();
  expired.resolve({ "mail:custom-mailboxes": "device" });
  await paused;
  expect(prefs.getSyncedPreference(favorite)).toBe(personal[favorite]);
  expect(prefs.getSyncedPreference("mail:custom-mailboxes")).toBe(
    personal["mail:custom-mailboxes"],
  );
  expect(writes()).toEqual([]);
});

it("doesn't roll an in-flight save back to an older broadcast or failed write", async () => {
  const first = deferred<void>(),
    second = deferred<void>();
  invoke
    .mockResolvedValueOnce(owned("a"))
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const prefs = await load();
  await prefs.loadSyncedPreferences();
  prefs.setSyncedPreference(favorite, '["a:old"]');
  prefs.setSyncedPreference(favorite, '["a:new"]');
  arrived(owned("a", { [favorite]: '["a:old"]', "otter:contrast": "110" }));
  expect(prefs.getSyncedPreference("otter:contrast")).toBe("110");
  expect(prefs.getSyncedPreference(favorite)).toBe('["a:new"]');
  first.reject(new Error("disk full"));
  second.resolve();
  await Promise.allSettled([first.promise, second.promise]);
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(prefs.getSyncedPreference(favorite)).toBe('["a:new"]');
});

it("doesn't roll back a newer arrival while recovering from a failed save", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const reload = deferred<Record<string, string>>();
  invoke
    .mockResolvedValueOnce(owned("a"))
    .mockRejectedValueOnce(new Error("disk full"))
    .mockReturnValueOnce(reload.promise);
  try {
    const prefs = await load();
    await prefs.loadSyncedPreferences();
    prefs.setSyncedPreference(favorite, '["a:failed"]');
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
    arrived(owned("a", { [favorite]: '["a:newer"]' }));
    reload.resolve(owned("a", { [favorite]: '["a:older"]' }));
    await reload.promise;
    await new Promise<void>((done) => setTimeout(done, 0));
    expect(prefs.getSyncedPreference(favorite)).toBe('["a:newer"]');
  } finally {
    warn.mockRestore();
  }
});

it("lets other windows and device events overtake the startup snapshot", async () => {
  const prior = deferred<Record<string, string>>();
  invoke.mockReturnValueOnce(prior.promise);
  const prefs = await load();
  const pending = prefs.loadSyncedPreferences();
  storage.set("otter:contrast", "115");
  prefs.syncedPreferenceChanged("otter:contrast");
  arrived(owned("a", { [hidden]: '["a:new"]' }));
  prior.resolve(owned("a", { [hidden]: "[]", "otter:contrast": "70" }));
  await pending;
  expect(prefs.getSyncedPreference("otter:contrast")).toBe("115");
  expect(prefs.getSyncedPreference(hidden)).toBe('["a:new"]');
  expect(writes()).toEqual([]);
});

it("keeps local and other-window edits over a late snapshot on a returning account", async () => {
  const prior = deferred<Record<string, string>>();
  storage.set("otter:preferences-owner", "b");
  storage.set("otter:contrast", "75");
  invoke.mockReturnValueOnce(prior.promise).mockResolvedValue(undefined);
  const prefs = await load();
  const pending = prefs.loadSyncedPreferences();
  prefs.setSyncedPreference("otter:theme:dark", "ocean");
  storage.set("otter:contrast", "115");
  prefs.syncedPreferenceChanged("otter:contrast");
  expect(writes()).toEqual([]);
  prior.resolve(
    owned("b", {
      [fields.canImport]: "false",
      "otter:contrast": "75",
      "otter:theme:dark": "grove",
    }),
  );
  await pending;
  expect(prefs.getSyncedPreference("otter:contrast")).toBe("115");
  expect(prefs.getSyncedPreference("otter:theme:dark")).toBe("ocean");
  expect(writes()).toEqual([
    ["preferences:setUi", { owner: "b", key: "otter:theme:dark", value: "ocean" }],
  ]);
});

it("drops a draft if the new snapshot belongs to another account", async () => {
  const loading = deferred<Record<string, string>>();
  storage.set("otter:preferences-owner", "a");
  invoke.mockReturnValueOnce(loading.promise);
  const prefs = await load();
  const pending = prefs.loadSyncedPreferences();
  prefs.setSyncedPreference(hidden, personal[hidden]);
  expect(storage.has(hidden)).toBe(false);
  const changed = vi.fn();
  prefs.onSyncedPreferenceChange(changed);
  loading.resolve(owned("b", { [fields.canImport]: "false" }));
  await pending;
  expect(changed).toHaveBeenCalledWith(hidden);
  expect(writes()).toEqual([]);
  expect(prefs.getSyncedPreference(hidden)).toBeNull();
});

it("keeps a startup edit when the account event confirms the same owner", async () => {
  const first = deferred<Record<string, string>>();
  storage.set("otter:preferences-owner", "a");
  invoke.mockReturnValueOnce(first.promise).mockResolvedValueOnce(owned("a"));
  const prefs = await load();
  const loading = prefs.loadSyncedPreferences();
  prefs.setSyncedPreference("otter:theme:dark", "ocean");
  account("a");
  first.resolve(owned("a", { "otter:theme:dark": "grove" }));
  await loading;
  expect(prefs.getSyncedPreference("otter:theme:dark")).toBe("ocean");
  expect(writes()).toEqual([
    ["preferences:setUi", { owner: "a", key: "otter:theme:dark", value: "ocean" }],
  ]);
});

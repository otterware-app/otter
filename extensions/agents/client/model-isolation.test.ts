import { testPort } from "@otter/client/testing";
import { UI_PREFERENCE_FIELDS as fields } from "@otter/contracts/operations";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const storage = new Map<string, string>();
const invoke = vi.fn();
const events = new Map<string, (payload: unknown) => void>();
const on = (name: string, receive: (payload: unknown) => void) => {
  events.set(name, receive);
  return () => events.delete(name);
};

type Preferences = typeof import("@otter/client/preferences");

async function load(): Promise<Preferences> {
  vi.resetModules();
  const { setHost } = await import("@otter/client/host");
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
  return import("@otter/client/preferences");
}

beforeEach(() => {
  storage.clear();
  events.clear();
  invoke.mockReset();
  (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke), on };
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
  "mail:sidebar": "{}",
  "calendar:teams": "[]",
};
const account = (owner?: string, signedIn = !!owner) =>
  events.get("otter:state")!({
    user: signedIn ? { id: owner, email: "a@example.test", name: null, picture: null } : null,
    accountDataId: owner,
    realtime: signedIn ? "live" : "off",
  });
const writes = () => invoke.mock.calls.filter(([name]) => name === "preferences:setUi");

it("resets the model picker's cache and the Mail and Calendar mirrors on account change", async () => {
  invoke.mockResolvedValueOnce(owned("a", personal)).mockResolvedValue(undefined);
  const prefs = await load();
  const models = await import("./model-prefs.ts");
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

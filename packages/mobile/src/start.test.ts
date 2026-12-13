import { clientFor } from "@otter/client/bridge";
import { host, type Host } from "@otter/client/host";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { createMobileHost, startup } from "./start.ts";

const state = vi.hoisted(() => ({
  stores: new Map<string, Map<string, string>>(),
  phonePlatform: vi.fn(() => ({ appVersion: "1.0" })),
  holds: [] as (() => boolean)[],
  writes: false,
}));

vi.mock("expo-sqlite/kv-store", () => ({
  SQLiteStorage: class {
    readonly values: Map<string, string>;
    constructor(name: string) {
      this.values = state.stores.get(name) ?? new Map();
      state.stores.set(name, this.values);
    }
    getItemSync(key: string) {
      return this.values.get(key) ?? null;
    }
    setItemSync(key: string, value: string) {
      this.values.set(key, value);
    }
  },
}));
vi.mock("expo-localization", () => ({ getLocales: () => [] }));
vi.mock("react-native", () => ({
  AccessibilityInfo: {},
  Appearance: { setColorScheme: vi.fn() },
  Linking: {},
}));
vi.mock("./client-host.ts", () => ({ phoneHost: (storage: Host["storage"]) => ({ storage }) }));
vi.mock("./native.ts", () => ({ native: { launchedAt: () => 42 } }));
vi.mock("./platform.ts", () => ({ phonePlatform: state.phonePlatform }));
vi.mock("./updates.ts", () => ({
  holdUpdateRestart: (busy: () => boolean) => state.holds.push(busy),
}));
vi.mock("@otter/runtime/writes", () => ({ writesUnderway: () => state.writes }));

beforeEach(() => {
  state.phonePlatform.mockClear();
  state.stores.clear();
  state.holds.length = 0;
  state.writes = false;
  vi.stubGlobal("desktopBridge", undefined);
});
afterEach(() => vi.unstubAllGlobals());

it("seeds missing settings only once and keeps demo data outside the installed profile", () => {
  const existing = {
    home: "otter",
    secretsService: "mail",
    mail: true,
    initialStorage: { theme: "light" },
  } as const;
  createMobileHost(existing);
  expect(state.phonePlatform).toHaveBeenLastCalledWith(
    expect.objectContaining({
      mail: true,
      backgroundCheckpoints: true,
      secretsService: "mail",
    }),
  );
  host().storage.set("theme", "dark");
  for (const home of ["fake", "fake-mail-benchmark"] as const) {
    createMobileHost({ ...existing, home });
    expect(host().storage.get("theme")).toBe("light");
    expect(state.phonePlatform).toHaveBeenLastCalledWith(
      expect.objectContaining({
        home,
        mail: false,
        backgroundCheckpoints: true,
        secretsService: "mail.fake",
      }),
    );
    host().storage.set("theme", "system");
  }
  createMobileHost(existing);
  expect(host().storage.get("theme")).toBe("dark");
  expect([...state.stores.keys()]).toEqual([
    "otter-storage.db",
    "fake-storage.db",
    "fake-mail-benchmark-storage.db",
  ]);
});

it("installs the selected app's transport on connect and protects pending writes from restart", async () => {
  const phone = createMobileHost({ home: "otter", secretsService: "agents" });
  expect(state.holds).toEqual([]);
  expect(Reflect.get(globalThis, "desktopBridge")).toBeUndefined();
  const reply = { items: ["ok"] };
  const call = vi.fn(async (channel: string, params?: unknown) => {
    expect(state.holds[0]!()).toBe(true);
    if (channel === "fail") return { error: "Offline" };
    expect(params).toEqual(reply);
    expect(params).not.toBe(reply);
    return { result: reply };
  });
  phone.connect(call);
  expect(startup.coreReadyAt).toBeGreaterThan(startup.launchedAt);
  const api = clientFor<{ echo(params: typeof reply): typeof reply; fail(): void }>();
  const result = await api("echo", reply);
  result.items.push("local");
  expect(reply.items).toEqual(["ok"]);
  await expect(api("fail")).rejects.toThrow("Offline");
  expect(state.holds[0]!()).toBe(false);
  state.writes = true;
  expect(state.holds[0]!()).toBe(true);
});

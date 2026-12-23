import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { Resources, RuntimeResources } from "@otter/runtime/scope";
import { gate } from "@otter/runtime/testing";
import { commit, writesUnderway } from "@otter/runtime/writes";
import { ipc } from "@otter/client/bridge";
import { host, type Host } from "@otter/client/host";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { createMobileHost, startup } from "./start.ts";

const state = vi.hoisted(() => ({
  stores: new Map<string, Map<string, string>>(),
  phonePlatform: vi.fn(() => ({ appVersion: "1.0" })),
  holds: [] as (() => boolean)[],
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

beforeEach(() => {
  state.phonePlatform.mockClear();
  state.stores.clear();
  state.holds.length = 0;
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
  const input = { accountId: "account", messageId: "message" };
  const labels = ["INBOX"];
  const runtime = Context.make(RuntimeResources, { current: new Resources() });
  const run = Effect.runSyncWith(runtime);
  phone.connect({
    bindCallback:
      (callback) =>
      (...args) =>
        run(Effect.sync(() => callback(...args))),
    rpc(message, respond) {
      expect(state.holds[0]!()).toBe(true);
      if (message._tag !== "Request") throw new Error(message._tag);
      const requestId = message.id;
      if (message.tag === "gmail:listAccounts") {
        respond({
          _tag: "Exit",
          requestId,
          exit: {
            _tag: "Failure",
            cause: [{ _tag: "Fail", error: { _tag: "ProviderOffline", message: "Offline" } }],
          },
        });
        return;
      }
      expect(message.payload).toEqual(input);
      expect(message.payload).not.toBe(input);
      respond({ _tag: "Exit", requestId, exit: { _tag: "Success", value: labels } });
    },
  });
  expect(startup.coreReadyAt).toBeGreaterThan(startup.launchedAt);
  const result = await ipc("gmail:getCachedLabelIds", input);
  result!.push("local");
  expect(labels).toEqual(["INBOX"]);
  await expect(ipc("gmail:listAccounts")).rejects.toMatchObject({
    _tag: "ProviderOffline",
    message: "Offline",
  });
  expect(state.holds[0]!()).toBe(false);
  const release = gate();
  const writing = Effect.runPromiseWith(runtime)(commit(Effect.promise(() => release.promise)));
  try {
    expect(writesUnderway()).toBe(false);
    expect(state.holds[0]!()).toBe(true);
  } finally {
    release.resolve();
    await writing;
  }
  expect(state.holds[0]!()).toBe(false);
});

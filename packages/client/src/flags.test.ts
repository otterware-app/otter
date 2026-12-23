import { testPort } from "./testing.ts";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { LAB_FLAGS_BY_ID, type ReleaseTrack } from "@otter/contracts/flags";

const storage = new Map<string, string>();
const invoke = vi.fn(() => Promise.resolve());
let track: ReleaseTrack | undefined;

type Flags = typeof import("./flags.ts");

async function load(): Promise<Flags & typeof import("./preferences.ts")> {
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
    ...(track ? { releaseTrack: () => track! } : {}),
  });
  return { ...(await import("./preferences.ts")), ...(await import("./flags.ts")) };
}

beforeEach(() => {
  storage.clear();
  invoke.mockClear();
  track = undefined;
  (globalThis as { desktopBridge?: unknown }).desktopBridge = {
    rpc: testPort(invoke),
    on: () => () => {},
  };
});

it("reads defaults, and the track as stable without the host saying", async () => {
  const { getLab, getReleaseTrack } = await load();
  expect(getReleaseTrack()).toBe("stable");
  expect(getLab("sidebar:compact-rail")).toBe(false);
  expect(getLab("browser:new-tab-home")).toBe("pinned");
});

it("keeps synced labs in otter:labs, synced to core, and local ones on the device", async () => {
  track = "nightly";
  const { getLab, setLab } = await load();
  setLab("browser:new-tab-home", "blank");
  setLab("labs:show-all-channels", true);
  expect(JSON.parse(storage.get("otter:labs")!)).toEqual({ "browser:new-tab-home": "blank" });
  expect(JSON.parse(storage.get("otter:labs:local")!)).toEqual({ "labs:show-all-channels": true });
  expect(invoke).toHaveBeenCalledWith("preferences:setUi", {
    key: "otter:labs",
    value: '{"browser:new-tab-home":"blank"}',
  });
  expect(invoke).not.toHaveBeenCalledWith(
    "preferences:setUi",
    expect.objectContaining({ key: "otter:labs:local" }),
  );
  expect(getLab("browser:new-tab-home")).toBe("blank");
  expect(getLab("labs:show-all-channels")).toBe(true);
});

it("refuses a value that isn't one, and resets to the default", async () => {
  const { getLab, isLabOverridden, resetLab, setLab } = await load();
  setLab("browser:new-tab-home", "nowhere" as "blank");
  expect(storage.has("otter:labs")).toBe(false);
  setLab("sidebar:compact-rail", true);
  expect(isLabOverridden("sidebar:compact-rail")).toBe(true);
  expect(getLab("sidebar:compact-rail")).toBe(true);
  resetLab("sidebar:compact-rail");
  expect(isLabOverridden("sidebar:compact-rail")).toBe(false);
  expect(getLab("sidebar:compact-rail")).toBe(false);
});

it("ignores junk in storage", async () => {
  storage.set("otter:labs", "{not json");
  storage.set("otter:labs:local", "[true]");
  const { getLab } = await load();
  expect(getLab("sidebar:compact-rail")).toBe(false);
  expect(getLab("labs:show-all-channels")).toBe(false);
});

it("shows nightly labs on nightly, and ignores a stored choice for them on stable", async () => {
  storage.set("otter:labs:local", '{"labs:show-all-channels":true}');
  const stable = await load();
  expect(stable.getLab("labs:show-all-channels")).toBe(false);
  expect(stable.isLabVisible(LAB_FLAGS_BY_ID["labs:show-all-channels"])).toBe(false);

  track = "nightly";
  const nightly = await load();
  expect(nightly.getLab("labs:show-all-channels")).toBe(true);
  expect(nightly.isLabVisible(LAB_FLAGS_BY_ID["labs:show-all-channels"])).toBe(true);
  expect(
    nightly.isLabVisible({ ...LAB_FLAGS_BY_ID["sidebar:compact-rail"], visibility: "dev" }),
  ).toBe(true);
});

it("lets the account's flags win over the user's, and tells subscribers", async () => {
  const { getAccountEntitlements, getLab, setAccountFlags, setLab, subscribeLabs } = await load();
  const heard = vi.fn();
  subscribeLabs(heard);
  setLab("sidebar:compact-rail", true);
  expect(heard).toHaveBeenCalledTimes(1);
  setAccountFlags({ "sidebar:compact-rail": false }, ["accounting"]);
  expect(heard).toHaveBeenCalledTimes(2);
  expect(getLab("sidebar:compact-rail")).toBe(false);
  expect([...getAccountEntitlements()]).toEqual(["accounting"]);
  const same = getAccountEntitlements();
  setAccountFlags({ "sidebar:compact-rail": false }, ["accounting"]);
  expect(heard).toHaveBeenCalledTimes(2);
  expect(getAccountEntitlements()).toBe(same);
  setAccountFlags(undefined, undefined);
  expect(getLab("sidebar:compact-rail")).toBe(true);
  expect(getAccountEntitlements().size).toBe(0);
});

it("hears another device's labs", async () => {
  const { getLab, subscribeLabs, syncedPreferenceChanged } = await load();
  const heard = vi.fn();
  subscribeLabs(heard);
  storage.set("otter:labs", '{"sidebar:compact-rail":true}');
  syncedPreferenceChanged("otter:labs");
  expect(heard).toHaveBeenCalledTimes(1);
  expect(getLab("sidebar:compact-rail")).toBe(true);
  syncedPreferenceChanged("otter:theme-source");
  expect(heard).toHaveBeenCalledTimes(1);
});

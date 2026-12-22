import * as Effect from "effect/Effect";
import { answering } from "../testing.ts";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { setPlatform, type Platform } from "../platform.ts";

const files = new Map<string, unknown>();
/** The account's store, as the copy here has it once synced. */
const store = new Map<string, unknown>();
const sync = vi.fn(async () => {});
const mutate = vi.fn(async (_mutations: unknown) => {});
vi.mock("../json-file.ts", () => ({
  readJson: (name: string) => Effect.sync(() => files.get(name)),
  writeJson: (name: string, value: unknown) => Effect.sync(() => void files.set(name, value)),
}));
vi.mock("../logger.ts", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), failure: vi.fn() },
}));
vi.mock("../events.ts", () => ({ broadcast: vi.fn() }));
vi.mock("../modules.ts", () => ({ runs: () => false, followUiPreferences: () => {} }));
const user = { id: "test-user" };
vi.mock("../identity/otter-account.ts", () => ({ getOtterUser: () => user }));
vi.mock("../identity/account-sync.ts", () => ({
  canImportLocalPreferences: Effect.succeed(true),
  syncAccountData: answering(sync),
  mutate: answering(mutate),
  onArrived: () => {},
  entry: (key: string) => Effect.sync(() => store.get(key)),
  entries: (prefix: string) =>
    Effect.sync(() =>
      [...store].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
    ),
}));
vi.mock("./keybindings-store.ts", () => ({
  readKeybindings: () => Effect.succeed({ rules: null }),
  writeKeybindings: vi.fn(),
}));

beforeEach(() => {
  files.clear();
  store.clear();
  sync.mockReset();
  mutate.mockClear();
  setPlatform({ relaySession: "cookie" } as Platform);
});
const { readUiPreferences, changeUiPreference } = await import("./preferences.ts");

it("waits for a new browser's account appearance before returning it", async () => {
  let synced!: () => void;
  sync.mockReturnValue(new Promise<void>((done) => (synced = done)));
  let ready = false;
  const loading = Effect.runPromise(readUiPreferences(true)).then((ui) => {
    ready = true;
    return ui;
  });
  await Promise.resolve();
  expect(ready).toBe(false);
  store.set("pref/otter:theme-source", "dark");
  store.set("pref/otter:theme", "grove");
  synced();
  expect(await loading).toEqual({ "otter:theme-source": "dark", "otter:theme": "grove" });
});

it("uses cached appearance without waiting for the network", async () => {
  files.set("ui-preferences.json", { "otter:theme": "ocean" });
  expect(await Effect.runPromise(readUiPreferences(true))).toEqual({ "otter:theme": "ocean" });
  expect(sync).not.toHaveBeenCalled();
});

it.each([
  ["system", "grove", "ocean", "grove"],
  ["system", "otter", "dusk", "dusk"],
  ["light", "otter", "dusk", "otter"],
  ["dark", "grove", "ocean", "ocean"],
  ["light", undefined, "ocean", "ocean"],
  ["dark", "grove", undefined, "grove"],
])(
  "folds a previous %s appearance into a single device theme",
  async (source, light, dark, theme) => {
    files.set("ui-preferences.json", {
      "otter:theme-source": source,
      "otter:theme:light": light,
      "otter:theme:dark": dark,
    });
    expect(await Effect.runPromise(readUiPreferences())).toEqual({
      "otter:theme-source": source,
      "otter:theme": theme,
    });
  },
);

it("rejects per-appearance writes", async () => {
  await expect(Effect.runPromise(changeUiPreference("otter:theme:light", "grove"))).rejects.toThrow(
    "Invalid UI preference",
  );
  expect(mutate).not.toHaveBeenCalled();
});

it("sends only what changed, one preference at a time", async () => {
  files.set("ui-preferences.json", { "otter:theme": "ocean" });
  store.set("pref/otter:theme", "ocean");
  await Effect.runPromise(changeUiPreference("otter:contrast", "more"));
  expect(mutate).toHaveBeenLastCalledWith([
    { op: "pref.set", name: "otter:contrast", value: "more" },
  ]);
});

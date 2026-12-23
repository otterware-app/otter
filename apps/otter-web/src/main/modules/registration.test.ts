import { testPort } from "@otter/client/testing";
// @vitest-environment jsdom
import { setHost } from "@otter/client/host";
import { afterEach, expect, it, vi } from "vite-plus/test";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("registers each shipped workspace once in manifest order and retains the rail's saved mode names", async () => {
  vi.stubGlobal("desktopBridge", {
    platform: "darwin",
    features: { browser: true, translation: true },
    on: () => () => {},
    rpc: testPort(async () => undefined),
  });
  setHost({
    storage: { get: () => null, set: () => {} },
    focused: () => true,
    onFocusChange: () => () => {},
    onLeave: () => () => {},
    notice: () => () => {},
    agentMark: () => undefined,
  });
  const { EXTENSIONS } = await import("../extensions/builtins");
  const { registerContributions } = await import("../extensions/contributions");
  const { modules, mail } = registerContributions(EXTENSIONS);
  expect(mail).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ owner: "mail", id: "sign-in-codes", optional: true }),
      expect.objectContaining({ owner: "calendar", id: "calendar-invites", optional: true }),
      expect.objectContaining({ owner: "translation", id: "translation", optional: true }),
    ]),
  );
  expect(modules.map(({ id, mode, manifest }) => [id, mode, manifest.home])).toEqual([
    ["mail", "mail", "INBOX"],
    ["calendar", "calendar", "week"],
    ["drive", "workspace:drive", "mine"],
    ["browser", "browser", "home"],
    ["agents", "agent", "new"],
    ["accounting", "workspace:accounting", "home"],
  ]);
  for (const module of modules) {
    expect(module.settingsPane).toBe(module.id);
    expect(module.Settings).toBeDefined();
  }

  const { firstLabelOf, modeOf, spaceOf } = await import("../shell/spaces");
  const { openModule } = await import("./navigation");
  const navigation = { resumeMail: vi.fn(), resumeChats: vi.fn(), openSpace: vi.fn() };
  for (const entry of modules) {
    if (entry.id === "accounting") continue;
    if (entry.space) {
      expect(firstLabelOf(entry.space)).toBe(entry.manifest.home);
      expect(modeOf(entry.space)).toBe(entry.mode);
      expect(spaceOf(entry.space, { accounts: [] })?.id).toBe(entry.space);
    }
    openModule(entry, undefined, navigation);
  }
  expect(navigation.resumeMail).toHaveBeenCalledOnce();
  expect(navigation.resumeChats).toHaveBeenCalledOnce();
  expect(navigation.openSpace.mock.calls).toEqual([
    ["__calendar__", "week", null],
    ["__drive__", "mine", null],
    ["__browser__", "home", null],
  ]);
  const drive = modules.find((entry) => entry.id === "drive")!;
  openModule(drive, { location: "folder", item: "file" }, navigation);
  expect(navigation.openSpace).toHaveBeenLastCalledWith("__drive__", "folder", "file");
}, 60000);

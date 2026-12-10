import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const SESSION = {};

const mocks = vi.hoisted(() => ({
  tabs: new Map<number, unknown>(),
  broadcast: vi.fn(),
  extensionDebugs: vi.fn(() => false),
}));

vi.mock("electron", () => ({
  app: { getVersion: () => "1.0.0" },
  ipcMain: { handle: vi.fn() },
  webContents: { fromId: (id: number) => mocks.tabs.get(id) },
}));
vi.mock("./browser.ts", () => ({ getBrowserSession: () => SESSION }));
vi.mock("./extensions.ts", () => ({
  createTab: vi.fn(),
  currentTabId: () => null,
  extensionDebugs: mocks.extensionDebugs,
  openTabIds: () => [...mocks.tabs.keys()],
}));
vi.mock("./host.ts", () => ({
  host: () => ({
    broadcast: mocks.broadcast,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  }),
}));

const { agentDrives, holdForUser, letAgentsIn, runAgentBrowser } = await import("./agent.ts");
const { diagnosticsReport, resetDiagnostics } = await import("./diagnostics.ts");

type Fake = ReturnType<typeof fakeTab>;

function fakeTab(id: number, { attachedBy }: { attachedBy?: string } = {}) {
  let attached = Boolean(attachedBy);
  let destroyed = false;
  const commands: { method: string; params: Record<string, unknown> }[] = [];
  let gate: Promise<void> | null = null;
  let gated = "Page.getFrameTree";
  const debug = Object.assign(new EventEmitter(), {
    attach: vi.fn(() => {
      if (attached) throw new Error("Another debugger is already attached.");
      attached = true;
    }),
    detach: vi.fn(() => {
      attached = false;
      debug.emit("detach", {}, "target closed");
    }),
    isAttached: () => attached,
    sendCommand: vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
      if (!attached) throw new Error("Debugger is not attached.");
      commands.push({ method, params });
      if (method === gated && gate) await gate;
      if (method === "Page.getFrameTree") {
        return { frameTree: { frame: { id: "main", url: "https://a.example.com/" } } };
      }
      if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
      if (method === "Runtime.evaluate") return { result: { value: '- button "Go"' } };
      return {};
    }),
  });
  const contents = Object.assign(new EventEmitter(), {
    id,
    session: SESSION,
    debugger: debug,
    isDestroyed: () => destroyed,
    isLoading: () => false,
    loadURL: vi.fn(async () => {}),
    executeJavaScript: vi.fn(async () => [800]),
    capturePage: vi.fn(async () => ({
      resize: () => ({ toPNG: () => Buffer.from("png") }),
    })),
    getURL: () => "https://a.example.com/",
    getTitle: () => "A",
    destroy() {
      destroyed = true;
      attached = false;
      contents.emit("destroyed");
    },
    /** Holds snapshots at reading the page until the returned function runs. */
    pause(method = "Page.getFrameTree") {
      gated = method;
      let open = () => {};
      gate = new Promise((resolve) => (open = resolve));
      return () => {
        gate = null;
        open();
      };
    },
    focusEmulation: () =>
      commands
        .filter((c) => c.method === "Emulation.setFocusEmulationEnabled")
        .map((c) => c.params.enabled),
  });
  mocks.tabs.set(id, contents);
  return contents;
}

const snapshot = (tab: Fake) => runAgentBrowser("snapshot", { tabId: tab.id });
const control = (tab: Fake) =>
  mocks.broadcast.mock.calls.findLast(
    ([channel, params]) => channel === "browser:agentControl" && params.webContentsId === tab.id,
  )?.[1].control;

const HELD = /user has taken control/;

beforeEach(() => resetDiagnostics());

afterEach(() => {
  for (const tab of mocks.tabs.values()) {
    const fake = tab as Fake;
    if (!fake.isDestroyed()) fake.destroy();
  }
  mocks.tabs.clear();
  vi.clearAllMocks();
});

it("attaches to read a tab, keeps it focused, and says an agent has it", async () => {
  const tab = fakeTab(1);
  expect(await snapshot(tab)).toContain('button "Go"');
  expect(tab.debugger.attach).toHaveBeenCalledOnce();
  expect(tab.focusEmulation()).toEqual([true]);
  expect(agentDrives(1)).toBe(true);
  expect(control(tab)).toBe("agent");
  expect(diagnosticsReport({ tab: 1 })).toContain('"state": "attached"');
});

it("gives a tab back: no debugger of its own, no focus override, and no agent until let in", async () => {
  const tab = fakeTab(2);
  await snapshot(tab);
  await holdForUser(2);
  expect(tab.debugger.isAttached()).toBe(false);
  expect(tab.focusEmulation()).toEqual([true, false]);
  expect(agentDrives(2)).toBe(false);
  expect(control(tab)).toBe("user");
  await expect(snapshot(tab)).rejects.toThrow(HELD);
  await expect(runAgentBrowser("click", { tabId: 2, x: 1, y: 1 })).rejects.toThrow(HELD);
  await expect(runAgentBrowser("navigate", { tabId: 2, url: "b.example.com" })).rejects.toThrow(
    HELD,
  );
  expect(tab.debugger.attach).toHaveBeenCalledOnce();
  // Looking without instrumenting still works, and says who has the tab.
  expect(await runAgentBrowser("tabs", {})).toEqual([
    expect.objectContaining({ tabId: 2, control: "user" }),
  ]);
  expect(await runAgentBrowser("diagnostics", { tabId: 2 })).toContain('"state": "released"');
});

it("resumes with fresh refs, refusing the old ones", async () => {
  const tab = fakeTab(3);
  await snapshot(tab);
  await holdForUser(3);
  letAgentsIn(3);
  expect(control(tab)).toBe(null);
  await snapshot(tab);
  expect(tab.debugger.attach).toHaveBeenCalledTimes(2);
  await holdForUser(3);
  letAgentsIn(3);
  await snapshot(tab);
  // The hold's, and the attachment's.
  expect(tab.listenerCount("destroyed")).toBe(2);
  expect(tab.debugger.listenerCount("message")).toBe(1);
  await expect(runAgentBrowser("click", { tabId: 3, ref: "s1f0e1" })).rejects.toThrow(
    /older snapshot|No element/,
  );
});

it("lets a chat that takes the tab back in", async () => {
  const tab = fakeTab(4);
  await holdForUser(4);
  await expect(snapshot(tab)).rejects.toThrow(HELD);
  expect(await runAgentBrowser("take", { tabId: 4, chatId: "c1" })).toContain('button "Go"');
  expect(control(tab)).toBe("agent");
});

it("leaves a debugger it found attached, undoing only its own focus override", async () => {
  const tab = fakeTab(5, { attachedBy: "someone else" });
  await snapshot(tab);
  expect(tab.debugger.attach).not.toHaveBeenCalled();
  await holdForUser(5);
  expect(tab.debugger.detach).not.toHaveBeenCalled();
  expect(tab.debugger.isAttached()).toBe(true);
  expect(tab.focusEmulation()).toEqual([true, false]);
});

it("won't attach to a tab an extension debugs", async () => {
  const tab = fakeTab(6);
  mocks.extensionDebugs.mockReturnValueOnce(true);
  await expect(snapshot(tab)).rejects.toThrow(/extension is debugging/);
  expect(tab.debugger.attach).not.toHaveBeenCalled();
  expect(agentDrives(6)).toBe(false);
});

it("stops work under way when the user takes the tab, and nothing queued reattaches", async () => {
  const tab = fakeTab(7);
  const resume = tab.pause();
  const first = snapshot(tab);
  const queued = snapshot(tab);
  await vi.waitFor(() => expect(tab.debugger.attach).toHaveBeenCalledOnce());
  const holding = holdForUser(7);
  resume();
  await holding;
  await expect(first).rejects.toThrow();
  await expect(queued).rejects.toThrow(HELD);
  expect(tab.debugger.attach).toHaveBeenCalledOnce();
  expect(tab.debugger.isAttached()).toBe(false);
  expect(agentDrives(7)).toBe(false);
});

it("forgets a tab whose debugger went away, or that closed", async () => {
  const tab = fakeTab(8);
  await snapshot(tab);
  tab.debugger.emit("detach", {}, "target closed");
  expect(agentDrives(8)).toBe(false);
  expect(control(tab)).toBe(null);
  expect(diagnosticsReport({ tab: 8 })).toContain('"reason": "target closed"');

  const closing = fakeTab(9);
  await snapshot(closing);
  closing.destroy();
  expect(agentDrives(9)).toBe(false);
  await expect(holdForUser(9)).resolves.toBeUndefined();
});

it("won't navigate when the user took the tab while the debugger was being set up", async () => {
  const tab = fakeTab(10);
  const resume = tab.pause("Target.setAutoAttach");
  const navigating = runAgentBrowser("navigate", { tabId: 10, url: "b.example.com" });
  await vi.waitFor(() => expect(tab.debugger.attach).toHaveBeenCalledOnce());
  const holding = holdForUser(10);
  resume();
  await holding;
  await expect(navigating).rejects.toThrow(HELD);
  expect(tab.loadURL).not.toHaveBeenCalled();
});

it("turns focus off when the user takes the tab while it was being turned on", async () => {
  const tab = fakeTab(11, { attachedBy: "someone else" });
  const resume = tab.pause("Emulation.setFocusEmulationEnabled");
  const reading = snapshot(tab);
  await vi.waitFor(() => expect(agentDrives(11)).toBe(true));
  const holding = holdForUser(11);
  resume();
  await holding;
  await expect(reading).rejects.toThrow();
  expect(tab.focusEmulation().at(-1)).toBe(false);
});

it("sees a tab the user holds only by its diagnostics, not a screenshot", async () => {
  const tab = fakeTab(12);
  expect(await runAgentBrowser("screenshot", { tabId: 12 })).toMatchObject({
    mimeType: "image/png",
  });
  await holdForUser(12);
  await expect(runAgentBrowser("screenshot", { tabId: 12 })).rejects.toThrow(HELD);
  expect(tab.capturePage).toHaveBeenCalledOnce();
});

it("hands a tab back once, however often it's asked, before an agent can attach again", async () => {
  const tab = fakeTab(13);
  await snapshot(tab);
  const resume = tab.pause("Emulation.setFocusEmulationEnabled");
  const first = holdForUser(13);
  const second = holdForUser(13);
  letAgentsIn(13);
  const reading = snapshot(tab);
  expect(agentDrives(13)).toBe(true);
  resume();
  await Promise.all([first, second, reading]);
  expect(tab.debugger.detach).toHaveBeenCalledOnce();
  expect(tab.debugger.attach).toHaveBeenCalledTimes(2);
  expect(tab.debugger.isAttached()).toBe(true);
});

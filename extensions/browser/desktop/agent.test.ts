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
vi.mock("./session.ts", () => ({ getBrowserSession: () => SESSION }));
vi.mock("./extensions/debugger.ts", () => ({ extensionDebugs: mocks.extensionDebugs }));
vi.mock("./extensions/tabs.ts", () => ({
  createTab: vi.fn(),
  currentTabId: () => null,
  openTabIds: () => [...mocks.tabs.keys()],
}));
vi.mock("./host.ts", () => ({
  host: () => ({
    broadcast: mocks.broadcast,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  }),
}));

const { agentDrives, holdForUser, letAgentsIn, runAgentBrowser } = await import("./agent.ts");
const { replaceOwners } = await import("./agent/session.ts");
const { diagnosticsReport, resetDiagnostics } = await import("./diagnostics.ts");

type Fake = ReturnType<typeof fakeTab>;

const picture = (width = 800, height = 600) => ({
  getSize: () => ({ width, height }),
  isEmpty: () => width === 0,
  resize: () => ({ toPNG: () => Buffer.from("png") }),
});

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
      if (method === "Runtime.evaluate") return { result: { value: contents.answer } };
      return {};
    }),
  });
  const contents = Object.assign(new EventEmitter(), {
    id,
    answer: '- button "Go"',
    lastExpression: () =>
      String(commands.findLast((c) => c.method === "Runtime.evaluate")?.params.expression),
    session: SESSION,
    debugger: debug,
    isDestroyed: () => destroyed,
    isLoading: (): boolean => false,
    loadURL: vi.fn(async () => {}),
    mainFrame: { executeJavaScript: vi.fn(async () => [800, 600]) },
    hostWebContents: {
      mainFrame: { visibilityState: "visible" },
      isDestroyed: () => false,
      setBackgroundThrottling: vi.fn(),
    },
    capturePage: vi.fn(async () => picture()),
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
  vi.useRealTimers();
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
  expect(tab.listenerCount("destroyed")).toBe(1);
  await holdForUser(3);
  expect(tab.listenerCount("destroyed")).toBe(1);
  expect(tab.debugger.listenerCount("message")).toBe(0);
  expect(tab.debugger.listenerCount("detach")).toBe(0);
  letAgentsIn(3);
  expect(control(tab)).toBe(null);
  await snapshot(tab);
  expect(tab.debugger.attach).toHaveBeenCalledTimes(2);
  await holdForUser(3);
  letAgentsIn(3);
  await snapshot(tab);
  expect(tab.listenerCount("destroyed")).toBe(1);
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
  expect(closing.debugger.listenerCount("message")).toBe(0);
  expect(closing.debugger.listenerCount("detach")).toBe(0);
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

it.each(["stop", "timeout"] as const)(
  "releases the loading listener and deadline on %s",
  async (finish) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const tab = fakeTab(14);
    tab.isLoading = () => true;
    const navigating = runAgentBrowser("navigate", { tabId: tab.id, url: "b.example.com" });
    await vi.advanceTimersByTimeAsync(400);
    expect(tab.listenerCount("did-stop-loading")).toBe(1);

    if (finish === "stop") tab.emit("did-stop-loading");
    else await vi.advanceTimersByTimeAsync(10_000);
    await expect(navigating).resolves.toContain('button "Go"');
    expect(tab.listenerCount("did-stop-loading")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("times out a hung loadURL without reporting the previous page as the result", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const tab = fakeTab(15);
  tab.loadURL.mockImplementation(() => new Promise(() => {}));
  const navigating = runAgentBrowser("navigate", { tabId: tab.id, url: "b.example.com" });
  const failure = expect(navigating).rejects.toThrow(/timed out/i);
  await vi.advanceTimersByTimeAsync(30_000);
  await failure;
  expect(tab.listenerCount("did-stop-loading")).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it("abandons a hung loadURL on handback before the load deadline", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const tab = fakeTab(19);
  tab.loadURL.mockImplementation(() => new Promise(() => {}));
  const navigating = runAgentBrowser("navigate", { tabId: tab.id, url: "b.example.com" });
  const failure = expect(navigating).rejects.toThrow(HELD);
  await vi.advanceTimersByTimeAsync(1);
  expect(tab.loadURL).toHaveBeenCalledOnce();
  await holdForUser(tab.id);
  await failure;
  expect(vi.getTimerCount()).toBe(0);
  expect(tab.debugger.isAttached()).toBe(false);
});

it.each(["held", "destroyed"] as const)(
  "stops waiting as soon as the tab is %s",
  async (reason) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const tab = fakeTab(16);
    tab.isLoading = () => true;
    const navigating = runAgentBrowser("navigate", { tabId: tab.id, url: "b.example.com" });
    const failure = expect(navigating).rejects.toThrow(reason === "held" ? HELD : /tab/);
    await vi.advanceTimersByTimeAsync(400);
    expect(tab.listenerCount("did-stop-loading")).toBe(1);
    if (reason === "held") await holdForUser(tab.id);
    else tab.destroy();
    await failure;
    expect(tab.listenerCount("did-stop-loading")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(mocks.broadcast).toHaveBeenCalledWith("browser:agentWorking", {
      webContentsId: tab.id,
      working: false,
    });
  },
);

it("stops waiting for a newly opened tab closed before the first snapshot", async () => {
  const { createTab } = await import("./extensions/tabs.ts");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const tab = fakeTab(17);
  vi.mocked(createTab).mockResolvedValueOnce(tab.id);
  const opening = runAgentBrowser("open", { url: "b.example.com" });
  const failure = expect(opening).rejects.toThrow(/tab/);
  await vi.advanceTimersByTimeAsync(100);
  tab.destroy();
  await failure;
  expect(tab.debugger.attach).not.toHaveBeenCalled();
  expect(tab.listenerCount("destroyed")).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it("doesn't resume a pending open after the user takes and returns the tab", async () => {
  const { createTab } = await import("./extensions/tabs.ts");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const tab = fakeTab(18);
  vi.mocked(createTab).mockResolvedValueOnce(tab.id);
  const pending = runAgentBrowser("open", { url: "b.example.com" });
  const outcome = pending.then(
    () => "snapshot",
    (error: Error) => error.message,
  );
  await vi.advanceTimersByTimeAsync(100);
  await holdForUser(tab.id);
  letAgentsIn(tab.id);
  await vi.advanceTimersByTimeAsync(400);
  expect(await outcome).toMatch(HELD);
  expect(tab.debugger.attach).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("drops both suspended and queued snapshots when the user gives the tab back immediately", async () => {
  const tab = fakeTab(20);
  const resume = tab.pause();
  const first = snapshot(tab);
  const queued = snapshot(tab);
  const results = Promise.allSettled([first, queued]);
  await vi.waitFor(() => expect(tab.debugger.attach).toHaveBeenCalledOnce());
  await holdForUser(tab.id);
  letAgentsIn(tab.id);
  resume();
  expect((await results).map((result) => result.status)).toEqual(["rejected", "rejected"]);
  expect(tab.debugger.attach).toHaveBeenCalledOnce();
  expect(await snapshot(tab)).toContain('button "Go"');
});

it("does not capture a screenshot across even a brief handback", async () => {
  const tab = fakeTab(21);
  let resume!: () => void;
  const measured = new Promise<void>((resolve) => {
    resume = resolve;
  });
  tab.mainFrame.executeJavaScript.mockImplementationOnce(async () => {
    await measured;
    return [800, 600];
  });
  const result = runAgentBrowser("screenshot", { tabId: tab.id });
  const expected = expect(result).rejects.toThrow(HELD);
  await holdForUser(tab.id);
  letAgentsIn(tab.id);
  resume();
  await expected;
  expect(tab.capturePage).not.toHaveBeenCalled();
});

it("does not resume stale input in a replacement debugger", async () => {
  const tab = fakeTab(22);
  await snapshot(tab);
  const resume = tab.pause("Input.dispatchKeyEvent");
  const pending = runAgentBrowser("press", { tabId: tab.id, key: "Tab" });
  const result = Promise.allSettled([pending]);
  await vi.waitFor(() =>
    expect(
      tab.debugger.sendCommand.mock.calls.some(([method]) => method === "Input.dispatchKeyEvent"),
    ).toBe(true),
  );
  await holdForUser(tab.id);
  letAgentsIn(tab.id);
  await snapshot(tab);
  resume();
  expect((await result)[0].status).toBe("rejected");
  expect(
    tab.debugger.sendCommand.mock.calls.filter(([method]) => method === "Input.dispatchKeyEvent"),
  ).toHaveLength(1);
});

it("waits for the first debugger setup before running a second command", async () => {
  const tab = fakeTab(23);
  const resume = tab.pause("Target.setAutoAttach");
  const reading = snapshot(tab);
  await vi.waitFor(() => expect(tab.debugger.attach).toHaveBeenCalledOnce());
  const command = runAgentBrowser("navigate", { tabId: tab.id, url: "example.test" });
  const outcome = Promise.allSettled([reading, command]);
  await new Promise((resolve) => setImmediate(resolve));
  const navigated = tab.loadURL.mock.calls.length;
  await holdForUser(tab.id);
  resume();
  await outcome;
  expect(navigated).toBe(0);
});

it("drops outstanding reads when a tab moves between chats", async () => {
  const tab = fakeTab(24);
  replaceOwners([[tab.id, "first"]]);
  const resume = tab.pause();
  const read = (chatId: string) => runAgentBrowser("snapshot", { tabId: tab.id, chatId });
  const result = expect(read("first")).rejects.toThrow("changed owners");
  await vi.waitFor(() => expect(tab.debugger.attach).toHaveBeenCalledOnce());
  replaceOwners([[tab.id, "second"]]);
  replaceOwners([null]);
  resume();
  await result;
  await expect(read("first")).rejects.toThrow("another chat");
  await expect(read("second")).resolves.toContain('button "Go"');
  expect(tab.debugger.attach).toHaveBeenCalledTimes(2);
});

it("never detaches a replacement debugger during handback", async () => {
  const tab = fakeTab(25);
  await snapshot(tab);
  const resume = tab.pause("Emulation.setFocusEmulationEnabled");
  const release = holdForUser(tab.id);
  await vi.waitFor(() => expect(tab.focusEmulation()).toEqual([true, false]));
  tab.debugger.emit("detach", {}, "replaced");
  tab.debugger.sendCommand.mockClear();
  resume();
  await release;
  expect(tab.debugger.sendCommand).not.toHaveBeenCalled();
  expect(tab.debugger.detach).not.toHaveBeenCalled();
  expect(tab.debugger.listenerCount("detach")).toBe(0);
});

it("rejects a stale command even if the debugger detached without its event", async () => {
  const tab = fakeTab(26);
  await snapshot(tab);
  tab.debugger.removeAllListeners("detach");
  tab.debugger.detach();
  await expect(runAgentBrowser("navigate", { tabId: 26, url: "example.test" })).rejects.toThrow(
    "debugger detached",
  );
  expect(tab.loadURL).not.toHaveBeenCalled();
  expect(tab.debugger.listenerCount("message")).toBe(0);
  expect(control(tab)).toBe(null);
  await expect(snapshot(tab)).resolves.toContain('button "Go"');
});

it("moves a tab through its history or to an address", async () => {
  const tab = fakeTab(41);
  const history = { goBack: vi.fn(), goForward: vi.fn() };
  Object.assign(tab, { navigationHistory: history });
  const navigate = (url?: string) => runAgentBrowser("navigate", { tabId: 41, url });
  await navigate("back");
  await navigate("forward");
  expect(history.goBack).toHaveBeenCalledOnce();
  expect(history.goForward).toHaveBeenCalledOnce();
  expect(tab.loadURL).not.toHaveBeenCalled();
  await navigate("example.com/a");
  expect(await navigate("http://example.com")).toContain('button "Go"');
  expect(tab.loadURL.mock.calls).toEqual([["https://example.com/a"], ["http://example.com"]]);
});

it.each(["other", "constructor"])('refuses the unknown command "%s"', async (command) => {
  await expect(runAgentBrowser(command, {})).rejects.toThrow(`No browser command "${command}".`);
});

it("lists the user's tabs and the chat's own, never another chat's", async () => {
  fakeTab(51);
  fakeTab(52);
  fakeTab(53);
  replaceOwners([
    [52, "mine"],
    [53, "other"],
  ]);
  expect(await runAgentBrowser("tabs", { chatId: "mine" })).toMatchObject([
    { tabId: 51, owner: "user" },
    { tabId: 52, owner: "chat" },
  ]);
  await expect(runAgentBrowser("snapshot", { tabId: 53, chatId: "mine" })).rejects.toThrow(
    "another chat's",
  );
});

const never = () => new Promise<never>(() => {});
const screenshot = (tab: Fake) => runAgentBrowser("screenshot", { tabId: tab.id });

it("gives up on a page that's never drawn, and pictures it once it is", async () => {
  vi.useFakeTimers();
  const tab = fakeTab(61);
  tab.capturePage.mockImplementation(never);
  const failure = expect(screenshot(tab)).rejects.toThrow(/isn't being drawn/);
  await vi.advanceTimersByTimeAsync(5_000);
  await failure;
  expect(vi.getTimerCount()).toBe(0);
  expect(mocks.broadcast).toHaveBeenLastCalledWith("browser:agentWorking", {
    webContentsId: tab.id,
    working: false,
  });
  tab.capturePage.mockImplementation(async () => picture());
  await expect(screenshot(tab)).resolves.toMatchObject({ mimeType: "image/png" });
});

it("tries again while a page is refused, stalled or only partly drawn", async () => {
  vi.useFakeTimers();
  const tab = fakeTab(62);
  tab.capturePage
    .mockRejectedValueOnce(new Error("UnknownVizError"))
    .mockImplementationOnce(never)
    .mockResolvedValueOnce(picture(0, 0))
    .mockResolvedValueOnce(picture(241, 147));
  const image = screenshot(tab);
  await vi.advanceTimersByTimeAsync(2_000);
  await expect(image).resolves.toMatchObject({ mimeType: "image/png" });
  expect(tab.capturePage).toHaveBeenCalledTimes(5);
});

it("stops taking a picture as soon as the user takes the tab", async () => {
  vi.useFakeTimers();
  const tab = fakeTab(63);
  tab.capturePage.mockImplementation(never);
  const failure = expect(screenshot(tab)).rejects.toThrow(HELD);
  await vi.advanceTimersByTimeAsync(100);
  await holdForUser(tab.id);
  await vi.advanceTimersByTimeAsync(1_200);
  await failure;
  expect(tab.capturePage).toHaveBeenCalledOnce();
});

it("keeps a hidden window drawing until every picture of its pages is taken", async () => {
  const tab = fakeTab(64);
  tab.hostWebContents.mainFrame.visibilityState = "hidden";
  let finish!: () => void;
  tab.capturePage.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => (finish = resolve));
    return picture();
  });
  const slow = screenshot(tab);
  await vi.waitFor(() => expect(tab.capturePage).toHaveBeenCalledOnce());
  await screenshot(tab);
  expect(tab.hostWebContents.setBackgroundThrottling.mock.lastCall).toEqual([false]);
  finish();
  await slow;
  expect(tab.hostWebContents.setBackgroundThrottling.mock.lastCall).toEqual([true]);
});

it("stops waiting for a page that hangs, and answers the next call", async () => {
  vi.useFakeTimers();
  const tab = fakeTab(65);
  await snapshot(tab);
  const resume = tab.pause("Runtime.evaluate");
  const hung = expect(snapshot(tab)).rejects.toThrow(/isn't responding/);
  await vi.advanceTimersByTimeAsync(10_000);
  await hung;
  expect(vi.getTimerCount()).toBe(0);
  resume();
  await expect(snapshot(tab)).resolves.toContain('button "Go"');
});

it("stops a script that never ends before loading another page", async () => {
  vi.useFakeTimers();
  const tab = fakeTab(66);
  await snapshot(tab);
  const resume = tab.pause("Runtime.evaluate");
  const navigating = runAgentBrowser("navigate", { tabId: tab.id, url: "b.example.com" });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(tab.debugger.sendCommand).toHaveBeenCalledWith("Runtime.terminateExecution");
  resume();
  await vi.advanceTimersByTimeAsync(400);
  await expect(navigating).resolves.toContain('button "Go"');
});

it("reads text a part at a time, whole and as it was, without spending the refs", async () => {
  const tab = fakeTab(67);
  const text = `${"Grüße,\n".repeat(2_857)}\u{1F9A6}\n  Ende – ß`;
  await snapshot(tab);
  const prefix = /"(s\d+f0)"\)$/.exec(tab.lastExpression())![1];
  const ref = `${prefix}e1`;
  tab.answer = text;
  let read = "";
  let offset: number | undefined;
  do {
    const part = (await runAgentBrowser("snapshot", { tabId: tab.id, ref, offset })) as string;
    expect(part.length).toBeLessThan(20_200);
    read += part.slice(part.indexOf("\n\n") + 2);
    offset = Number(/go on with offset: (\d+)/.exec(part)?.[1]) || undefined;
  } while (offset);
  expect(read).toBe(text);
  expect(await runAgentBrowser("snapshot", { tabId: tab.id, text: true })).toContain("Grüße,\n");
  const nothing = { ref: null, text: null, offset: null };
  expect(
    await runAgentBrowser("snapshot", { tabId: tab.id, ref, text: null, offset: null }),
  ).toMatch(/Characters 0 to/);
  expect(await runAgentBrowser("snapshot", { tabId: tab.id, ...nothing })).not.toMatch(
    /Characters/,
  );
  await snapshot(tab);
  await expect(runAgentBrowser("snapshot", { tabId: tab.id, ref: "s0f0e1" })).rejects.toThrow(
    /older snapshot/,
  );
  await expect(
    runAgentBrowser("snapshot", { tabId: tab.id, text: true, offset: -1 }),
  ).rejects.toThrow(/offset/);
  await holdForUser(tab.id);
  await expect(runAgentBrowser("snapshot", { tabId: tab.id, ref })).rejects.toThrow(HELD);
});

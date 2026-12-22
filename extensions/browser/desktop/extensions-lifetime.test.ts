import * as Effect from "effect/Effect";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  fromId: vi.fn(),
  mainWindow: vi.fn(),
  app: new (require("node:events").EventEmitter)() as EventEmitter,
  extensions: new (require("node:events").EventEmitter)() as EventEmitter,
  workers: new (require("node:events").EventEmitter)() as EventEmitter,
  start: vi.fn(),
  running: vi.fn(),
  worker: vi.fn(),
  broadcasts: vi.fn(),
  notices: [] as (EventEmitter & { close: ReturnType<typeof vi.fn> })[],
  warns: vi.fn(),
}));

vi.mock("electron", () => ({
  app: mocks.app,
  webContents: { fromId: mocks.fromId },
  ipcMain: {
    handle: (channel: string, handler: () => unknown) => mocks.handlers.set(channel, handler),
  },
  Notification: class extends EventEmitter {
    close = vi.fn();
    show() {
      mocks.notices.push(this);
    }
  },
}));
vi.mock("electron-chrome-web-store", () => ({ uninstallExtension: vi.fn() }));
vi.mock("./host.ts", () => ({
  host: () => ({
    broadcast: mocks.broadcasts,
    logger: { info: vi.fn(), warn: mocks.warns, error: vi.fn() },
    mainWindow: mocks.mainWindow,
  }),
}));
vi.mock("./os/index.ts", () => ({ browserOS: { nativeMessagingDirectories: () => [] } }));
vi.mock("./native-messaging-ipc.ts", () => ({ enableNativeMessaging: vi.fn() }));
vi.mock("./thumbnails.ts", () => ({
  leavingTab: vi.fn(),
  setThumbnailActiveTab: vi.fn(),
  trackThumbnail: vi.fn(),
}));
vi.mock("./session.ts", () => ({
  getBrowserSession: () => session,
}));

const first = "a".repeat(32);
const other = "b".repeat(32);
const withTabs = "c".repeat(32);
const extension = (id: string) => ({
  id,
  name: "Example",
  manifest: {
    permissions: id === withTabs ? ["tabs"] : ["debugger"],
    background: { service_worker: "worker.js" },
  },
});
const session = {
  registerPreloadScript: vi.fn(),
  extensions: Object.assign(mocks.extensions, { getExtension: extension }),
  serviceWorkers: Object.assign(mocks.workers, {
    getAllRunning: mocks.running,
    getWorkerFromVersionID: mocks.worker,
    startWorkerForScope: mocks.start,
  }),
};
const page = (id = first) => {
  const url = "chrome-extension://" + id + "/popup.html";
  return Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    getURL: vi.fn(() => url),
    send: vi.fn(),
  });
};
function call(id: string, name: string, ...args: unknown[]) {
  const sender = page(id);
  return mocks.handlers.get("crx:call")!(
    { sender, senderFrame: { url: sender.getURL() } },
    id,
    name,
    args,
  );
}
const listen = (id: string, sender?: ReturnType<typeof page>, name = "windows.onFocusChanged") =>
  mocks.handlers.get("crx:listen")!(
    sender
      ? { sender, senderFrame: { url: sender.getURL() } }
      : { serviceWorker: { scope: "chrome-extension://" + id + "/" } },
    id,
    name,
  );
const focus = (id = 12) => mocks.app.emit("browser-window-focus", {}, { id });
const unload = (id = first) => mocks.extensions.emit("extension-unloaded", {}, extension(id));

const { setupExtensions, trackTab } = await import("./extensions.ts");
const { attach, agentTab, holdForUser, letAgentsIn } = await import("./agent/session.ts");
const { createTab } = await import("./extensions/tabs.ts");
const { extensionDebugs } = await import("./extensions/debugger.ts");
setupExtensions("/preload.js");

beforeEach(() => {
  vi.useFakeTimers();
  mocks.start.mockResolvedValue(null);
  mocks.running.mockReturnValue({});
});

afterEach(async () => {
  unload();
  unload(other);
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  mocks.notices.length = 0;
  mocks.mainWindow.mockReset();
  mocks.fromId.mockReset();
  vi.clearAllMocks();
});

it("releases resolved tab requests immediately", async () => {
  const ready = createTab("https://example.test");
  const { requestId } = mocks.broadcasts.mock.calls[0]![1];
  mocks.handlers.get("browser:tabCreated")!({}, { requestId, webContentsId: 123 });
  expect(await ready).toBe(123);
  expect(vi.getTimerCount()).toBe(0);
});

it("does not deliver to a page that navigated away or a page from an earlier install", async () => {
  const moved = page();
  const prior = page();
  listen(first, moved);
  listen(first, prior);
  moved.getURL.mockReturnValue("https://example.test");
  focus(1);
  expect(moved.send).not.toHaveBeenCalled();
  expect(prior.send).toHaveBeenCalledOnce();
  unload();
  const current = page();
  listen(first, current);
  focus(2);
  expect(prior.send).toHaveBeenCalledOnce();
  expect(prior.listenerCount("destroyed")).toBe(0);
  expect(current.send).toHaveBeenCalledOnce();
});

it("does not hand delayed events to a reinstalled extension's worker", async () => {
  const old = { send: vi.fn() };
  let resume!: (worker: typeof old) => void;
  const waking = new Promise<typeof old>((resolve) => {
    resume = resolve;
  });
  const next = { send: vi.fn() };
  mocks.start.mockReturnValueOnce(waking).mockResolvedValueOnce(next);
  listen(first);
  focus(5);
  unload();
  listen(first);
  focus(6);
  listen(first);
  resume(old);
  await vi.advanceTimersByTimeAsync(20);
  expect(mocks.start).toHaveBeenCalledTimes(2);
  expect(old.send).not.toHaveBeenCalled();
  expect(next.send).toHaveBeenCalledExactlyOnceWith("crx:event", "windows.onFocusChanged", [6]);
});

it("stops waiting for listeners when the extension worker fails or registers", async () => {
  mocks.start.mockRejectedValueOnce(new Error("worker unavailable"));
  listen(first);
  focus();
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.getTimerCount()).toBe(0);
  expect(mocks.warns).toHaveBeenCalledTimes(1);
  unload();
  const worker = { send: vi.fn() };
  mocks.start.mockResolvedValueOnce(worker);
  listen(first);
  focus();
  listen(first);
  await vi.advanceTimersByTimeAsync(35);
  expect(vi.getTimerCount()).toBe(0);
  expect(worker.send).toHaveBeenCalledOnce();
});

it("keeps notifications private to the extension, including delayed close callbacks", async () => {
  await call(first, "notifications.create", "shared", { title: "one" });
  await call(other, "notifications.create", "shared", { title: "two" });
  expect(mocks.notices[0]!.close).not.toHaveBeenCalled();
  await call(first, "notifications.update", "shared", { title: "updated" });
  mocks.notices[0]!.emit("close");
  expect(await call(first, "notifications.getAll")).toEqual({ shared: true });
  unload(first);
  expect(mocks.notices[2]!.close).toHaveBeenCalledOnce();
  expect(await call(first, "notifications.getAll")).toEqual({});
  expect(await call(other, "notifications.getAll")).toEqual({ shared: true });
});

it("clears toolbar and privacy overrides when an extension unloads", async () => {
  await call(first, "action.setTitle", { title: "old" });
  await call(first, "privacy.set", "demo", { value: false });
  unload();
  expect(await call(first, "action.getTitle", {})).toBe("Example");
  expect(await call(first, "privacy.get", "demo")).toMatchObject({ value: true });
});

function trackedTab(id: number, owned = true) {
  let attached = !owned;
  const debug = Object.assign(new EventEmitter(), {
    attach: vi.fn(() => {
      attached = true;
    }),
    detach: vi.fn(() => {
      attached = false;
    }),
    isAttached: () => attached,
    sendCommand: vi.fn(async () => {}),
  });
  const tab = Object.assign(page(), {
    id,
    session,
    debugger: debug,
    isLoading: () => false,
    isAudioMuted: () => false,
    isCurrentlyAudible: () => false,
    getTitle: () => "Example",
  });
  trackTab(tab as unknown as Electron.WebContents);

  mocks.fromId.mockReturnValue(tab);
  return tab;
}

it("respects the calling extension's permissions when populating a window with tabs", async () => {
  const owner = {
    id: 8,
    isFocused: () => true,
    isFullScreen: () => false,
    isMinimized: () => false,
    isMaximized: () => false,
    getBounds: () => ({ x: 0, y: 0, width: 900, height: 600 }),
  };
  mocks.mainWindow.mockReturnValue(owner);
  const tab = trackedTab(13);
  try {
    expect(await call(first, "windows.getCurrent")).not.toHaveProperty("tabs");
    const restricted = await call(first, "windows.getLastFocused", { populate: true });
    expect(restricted).toMatchObject({ id: owner.id, tabs: [{ id: tab.id }] });
    expect(restricted).not.toHaveProperty("tabs.0.url");
    expect(restricted).not.toHaveProperty("tabs.0.title");
    expect(await call(withTabs, "windows.getAll", { populate: true })).toMatchObject([
      { id: owner.id, tabs: [{ id: tab.id, url: tab.getURL(), title: "Example" }] },
    ]);
  } finally {
    tab.emit("destroyed");
  }
});

it("keeps agent and extension debuggers exclusive through an asynchronous handback", async () => {
  const tab = trackedTab(14);
  const target = { tabId: tab.id };
  try {
    await Effect.runPromise(attach(agentTab(tab.id)));
    await expect(call(first, "debugger.attach", target)).rejects.toThrow("Another debugger");
    let finish!: () => void;
    const cleanup = new Promise<void>((resolve) => {
      finish = resolve;
    });
    tab.debugger.sendCommand.mockReturnValueOnce(cleanup);
    const handback = holdForUser(tab.id);
    await expect(call(first, "debugger.attach", target)).rejects.toThrow("Another debugger");
    finish();
    await handback;
    await call(first, "debugger.attach", target);
    expect(extensionDebugs(tab.id)).toBe(true);
    letAgentsIn(tab.id);
    await expect(Effect.runPromise(attach(agentTab(tab.id)))).rejects.toThrow(
      "An extension is debugging",
    );
    await call(first, "debugger.detach", target);
    expect(extensionDebugs(tab.id)).toBe(false);
  } finally {
    tab.emit("destroyed");
  }
});

it.each([true, false])(
  "retire debugger listeners on unload without detaching a borrowed debugger (owned %s)",
  async (owned) => {
    const id = owned ? 5 : 6;
    const tab = trackedTab(id, owned);
    const debug = tab.debugger;
    await call(first, "debugger.attach", { tabId: id });
    expect(extensionDebugs(id)).toBe(true);
    unload();
    expect(debug.detach).toHaveBeenCalledTimes(owned ? 1 : 0);
    expect(debug.listenerCount("message")).toBe(0);
    expect(debug.listenerCount("detach")).toBe(0);
    expect(extensionDebugs(id)).toBe(false);
    tab.emit("destroyed");
  },
);

it("preserves event order through a cold start until the worker registers its handler", async () => {
  const worker = { send: vi.fn() };
  mocks.start.mockResolvedValueOnce(worker);
  listen(first);
  focus(1);
  await vi.advanceTimersByTimeAsync(1);
  mocks.running.mockReturnValue({ 123: { scope: "chrome-extension://" + first + "/" } });
  mocks.worker.mockReturnValue(worker);
  focus(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(worker.send).not.toHaveBeenCalled();
  listen(first);
  await vi.advanceTimersByTimeAsync(1);
  expect(worker.send.mock.calls.map((call) => call[2])).toEqual([[1], [2]]);
  expect(mocks.start).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("still closes the rest of an extension's notifications when one close fails", async () => {
  await call(first, "notifications.create", "one", {});
  await call(first, "notifications.create", "two", {});
  mocks.notices[0]!.close.mockImplementation(() => {
    throw new Error("already closed");
  });
  unload();
  expect(mocks.notices[1]!.close).toHaveBeenCalledOnce();
  expect(await call(first, "notifications.getAll")).toEqual({});
});

it("applies tab visibility to changed fields as well as the tab record", async () => {
  const sender = page();
  listen(first, sender, "tabs.onUpdated");
  const tab = Object.assign(page(), {
    id: 193,
    isLoading: () => false,
    isAudioMuted: () => false,
    isCurrentlyAudible: () => false,
    getTitle: () => "Example",
  });
  trackTab(tab as unknown as Electron.WebContents);
  try {
    tab.emit("did-navigate", {}, "https://example.test/");
    tab.emit("page-title-updated", {}, "Example");
    tab.emit("page-favicon-updated", {}, ["https://example.test/icon.png"]);
    tab.emit("did-stop-loading");
    for (const [, , [, change, snapshot]] of sender.send.mock.calls) {
      for (const field of ["url", "title", "favIconUrl"]) {
        expect(change).not.toHaveProperty(field);
        expect(snapshot).not.toHaveProperty(field);
      }
    }
    expect(sender.send).toHaveBeenLastCalledWith("crx:event", "tabs.onUpdated", [
      193,
      { status: "complete" },
      expect.anything(),
    ]);
  } finally {
    tab.emit("destroyed");
  }
});

it("finds the tabs an extension's query describes", async () => {
  mocks.mainWindow.mockReturnValue({ id: 8 });
  const tab = trackedTab(21);
  tab.getURL.mockReturnValue("https://example.test/a");
  const finds = async (query: unknown, id = withTabs) =>
    ((await call(id, "tabs.query", query)) as unknown[]).length === 1;
  try {
    for (const query of [
      undefined,
      {},
      { active: false },
      { highlighted: false, audible: false },
      { currentWindow: true, lastFocusedWindow: true },
      { currentWindow: false },
      { windowId: 8 },
      { windowId: -2 },
      { status: "complete", title: "Example" },
      { status: 1, title: 2 },
      { url: "<all_urls>" },
      { url: ["https://none.test/*", "<all_urls>"] },
    ]) {
      expect(await finds(query), JSON.stringify(query)).toBe(true);
    }
    for (const query of [
      { active: true },
      { highlighted: true },
      { audible: true },
      { windowId: 9 },
      { status: "loading" },
      { title: "Other" },
      { url: "https://none.test/*" },
      { url: [] },
    ]) {
      expect(await finds(query), JSON.stringify(query)).toBe(false);
    }
    expect(await finds({ url: "<all_urls>" }, first)).toBe(false);
  } finally {
    tab.emit("destroyed");
  }
});

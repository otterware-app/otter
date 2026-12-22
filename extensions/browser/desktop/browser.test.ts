import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { isPageUrl, popupPolicy } from "./navigation-policy.ts";

const mocks = vi.hoisted(() => ({
  updateExtensions: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("electron", () => ({
  app: { getVersion: () => "1.0.0" },
  session: {},
  webContents: { fromId: () => undefined },
}));
vi.mock("electron-chrome-web-store", () => ({
  installChromeWebStore: vi.fn(),
  updateExtensions: mocks.updateExtensions,
}));
vi.mock("./extensions.ts", () => ({ trackTab: vi.fn() }));
vi.mock("./host.ts", () => ({
  host: () => ({
    broadcast: vi.fn(),
    logger: mocks.logger,
    modifierKey: "ctrlKey",
    followHistoryButtons: vi.fn(),
  }),
}));

const session = {} as Electron.Session;

afterEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

async function checkOnce(rejection: unknown) {
  mocks.updateExtensions.mockRejectedValueOnce(rejection);
  const unhandled = vi.fn();
  process.on("unhandledRejection", unhandled);
  const { keepExtensionsUpdated } = await import("./browser.ts");
  keepExtensionsUpdated(session);
  await new Promise((resolve) => setTimeout(resolve, 0));
  process.off("unhandledRejection", unhandled);
  expect(mocks.updateExtensions).toHaveBeenCalledOnce();
  expect(unhandled).not.toHaveBeenCalled();
}

it("warns, and doesn't leave unhandled, an update check the network failed", async () => {
  const timeout = Object.assign(new Error("Connect Timeout Error"), {
    name: "ConnectTimeoutError",
  });
  await checkOnce(new TypeError("fetch failed", { cause: timeout }));
  expect(mocks.logger.warn).toHaveBeenCalledWith(
    "browser",
    "Couldn't check for extension updates",
    { error: "ConnectTimeoutError: Connect Timeout Error" },
  );
  expect(mocks.logger.error).not.toHaveBeenCalled();
});

it("reports any other update failure", async () => {
  const error = new SyntaxError("Unexpected token");
  await checkOnce(error);
  expect(mocks.logger.error).toHaveBeenCalledWith("browser", "Extension update failed", error);
});

type Listener = (...args: unknown[]) => void;
function emitter() {
  const listeners = new Map<string, Listener>();
  return {
    on: (name: string, listener: Listener) => listeners.set(name, listener),
    once: (name: string, listener: Listener) => listeners.set(name, listener),
    emit: (name: string, ...args: unknown[]) => listeners.get(name)?.(...args),
  };
}

async function pressInPage(...inputs: Partial<Electron.Input>[]) {
  const host = { ...emitter(), send: vi.fn() };
  const win = { webContents: host, isDestroyed: () => false } as unknown as Electron.BrowserWindow;
  const page = { ...emitter(), id: 7, setWindowOpenHandler: vi.fn(), getURL: () => "" };
  const { attachBrowser } = await import("./browser.ts");
  attachBrowser(win);
  host.emit("did-attach-webview", {}, page);
  const event = { preventDefault: vi.fn() };
  for (const input of inputs) {
    page.emit("before-input-event", event, {
      type: "keyDown",
      control: false,
      meta: false,
      alt: false,
      shift: false,
      ...input,
    });
  }
  return { event, send: host.send };
}

it("asks the page's panel to find when ⌘F / Ctrl+F is pressed in the page", async () => {
  const { event, send } = await pressInPage({ key: "f", control: true });
  expect(event.preventDefault).toHaveBeenCalled();
  expect(send).toHaveBeenCalledWith("browser:find", { webContentsId: 7 });
});

it("leaves the page its other keys", async () => {
  const { event, send } = await pressInPage({ key: "f" });
  expect(event.preventDefault).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it.each([
  { key: "E", control: true, shift: false },
  { key: "B", control: true, shift: true },
  { key: "F", control: true, shift: true },
])("hands the app its shortcut %o pressed in a page", async (input) => {
  const { event, send } = await pressInPage(input);
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(send.mock.calls).toEqual([
    ["keybindings:keydown", { key: input.key.toLowerCase(), ctrlKey: true, shiftKey: input.shift }],
  ]);
});

it.each<Partial<Electron.Input>>([
  { key: "e", control: true, shift: true },
  { key: "b", control: true },
  { key: "e", control: true, alt: true },
  { key: "f", control: true, meta: true },
  { key: "f", control: true, type: "keyUp" },
  { key: "f", meta: true },
  { key: "Tab" },
  { key: "Tab", control: true, alt: true },
  { key: "Tab", control: true, type: "keyUp" },
])("leaves the page %o", async (input) => {
  const { event, send } = await pressInPage(input);
  expect(event.preventDefault).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("switches tabs with ⌃Tab until ⌃ is let go", async () => {
  const { event, send } = await pressInPage(
    { key: "Tab", control: true },
    { key: "Tab", control: true, shift: true },
    { key: "Control", type: "keyUp" },
    { key: "a" },
  );
  expect(event.preventDefault).toHaveBeenCalledTimes(2);
  expect(send.mock.calls).toEqual([
    ["browser:switchTabs", { back: false }],
    ["browser:switchTabs", { back: true }],
    ["browser:switchTabsDone"],
  ]);
});

it("ends switching at the first key without ⌃, its release having been missed", async () => {
  const { send } = await pressInPage({ key: "Tab", control: true }, { key: "a" }, { key: "b" });
  expect(send.mock.calls.map(([channel]) => channel)).toEqual([
    "browser:switchTabs",
    "browser:switchTabsDone",
  ]);
});

describe("windows pages open", () => {
  const opener = ["https://app.example.com/inbox", ""];
  const cases: [string, string, string[], string, string][] = [
    ["https://accounts.example.com/login", "new-window", opener, "window", "popup"],
    ["https://example.com/", "foreground-tab", opener, "tab", "tab"],
    ["https://example.com/", "background-tab", opener, "tab", "tab"],
    ["about:blank", "new-window", opener, "window", "blank"],
    // A tab would lose the opener that fills it.
    ["about:blank", "foreground-tab", opener, "window", "blank"],
    ["blob:https://app.example.com/0b7c-uuid", "new-window", opener, "window", "same-origin-blob"],
    // A frame's blob, its origin the referrer's.
    [
      "blob:https://challenges.cloudflare.com/uuid",
      "foreground-tab",
      ["https://app.example.com/", "https://challenges.cloudflare.com/cdn-cgi/x"],
      "window",
      "same-origin-blob",
    ],
    ["blob:https://evil.example.net/uuid", "new-window", opener, "none", "foreign-blob"],
    ["blob:null/uuid", "new-window", opener, "none", "foreign-blob"],
    ["about:srcdoc", "new-window", opener, "none", "scheme"],
    ["data:text/html,<script>alert(1)</script>", "new-window", opener, "none", "scheme"],
    ["javascript:alert(1)", "new-window", opener, "none", "scheme"],
    ["file:///etc/passwd", "new-window", opener, "none", "scheme"],
    ["not a url", "new-window", opener, "none", "malformed"],
  ];
  it.each(cases)("%s (%s)", (url, disposition, openers, open, reason) => {
    expect(popupPolicy(url, disposition, openers)).toEqual({ open, reason });
  });

  it("keeps a tab's own addresses to pages", () => {
    expect(isPageUrl("https://example.com/")).toBe(true);
    for (const url of ["about:blank", "blob:https://example.com/u", "file:///x", "data:,x"]) {
      expect(isPageUrl(url)).toBe(false);
    }
  });

  it("opens an allowed window with nothing beyond its size, and records why", async () => {
    const host = { ...emitter(), send: vi.fn() };
    const win = {
      webContents: host,
      isDestroyed: () => false,
    } as unknown as Electron.BrowserWindow;
    const page = {
      ...emitter(),
      id: 9,
      getURL: () => "https://app.example.com/inbox?secret=1",
      setWindowOpenHandler: vi.fn(),
    };
    const { preparePage } = await import("./page.ts");
    const { diagnosticsReport } = await import("./diagnostics.ts");
    preparePage(win, page as unknown as Electron.WebContents);
    const handler = page.setWindowOpenHandler.mock.calls[0]![0] as (
      details: Partial<Electron.HandlerDetails>,
    ) => unknown;
    const referrer = { url: "", policy: "default" as const };
    expect(handler({ url: "about:blank", disposition: "new-window", referrer })).toEqual({
      action: "allow",
      overrideBrowserWindowOptions: { width: 520, height: 680 },
    });
    expect(handler({ url: "data:,x", disposition: "new-window", referrer })).toEqual({
      action: "deny",
    });
    expect(host.send).not.toHaveBeenCalled();
    const report = diagnosticsReport({ tab: 9 });
    expect(report).toContain('"reason": "blank"');
    expect(report).toContain('"reason": "scheme"');
    expect(report).not.toContain("secret");
    handler({ url: "zoommtg://zoom.us/join?confno=123", disposition: "new-window", referrer });
    expect(diagnosticsReport({ tab: 9 })).not.toContain("zoommtg");
  });
});

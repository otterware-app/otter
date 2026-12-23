import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const fixture = vi.hoisted(() => ({
  app: null as unknown as import("node:events").EventEmitter,
  children: [] as Array<
    import("node:events").EventEmitter & { postMessage: (message: unknown) => void }
  >,
  error: vi.fn(),
  warn: vi.fn(),
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: vi.fn((text: string) => Buffer.from(`sealed:${text}`)),
  },
}));

vi.mock("@otter/extension-browser/main", () => ({ runAgentBrowser: vi.fn() }));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  fixture.app = Object.assign(new EventEmitter(), {
    whenReady: () => Promise.resolve(),
    getPath: () => "/tmp",
    getVersion: () => "0.0.0",
    isPackaged: false,
  });
  return {
    app: fixture.app,
    clipboard: {},
    dialog: {},
    ipcMain: { on: vi.fn() },
    nativeImage: {},
    Notification: {},
    powerMonitor: { on: vi.fn(), getSystemIdleTime: () => 0 },
    safeStorage: fixture.safeStorage,
    shell: {},
    utilityProcess: {
      fork: () => {
        const child = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
        fixture.children.push(child);
        return child;
      },
    },
  };
});
vi.mock("./error-reports.ts", () => ({
  reportedByBackend: vi.fn(),
  followErrorReportsConfig: vi.fn(),
  sendsErrorReports: false,
}));
vi.mock("./ipc.ts", () => ({ broadcast: vi.fn() }));
vi.mock("./logger.ts", () => ({
  logger: { error: fixture.error, warn: fixture.warn },
  writeLog: vi.fn(),
}));
vi.mock("./os/index.ts", () => ({ hostOS: {} }));
vi.mock("./resources.ts", () => ({ agentIconImage: vi.fn() }));
vi.mock("./services/open-message-target.ts", () => ({ setPendingOpenMessage: vi.fn() }));
vi.mock("./windows/main-window.ts", () => ({ focusMainWindow: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  fixture.children.length = 0;
  fixture.error.mockClear();
  fixture.warn.mockClear();
  fixture.safeStorage.isEncryptionAvailable.mockClear().mockReturnValue(true);
  fixture.safeStorage.encryptString.mockClear();
});

async function start() {
  const { startBackend } = await import("./backend-host.ts");
  void startBackend();
  await Promise.resolve();
  return fixture.children[0]!;
}

describe("the mail backend's exit", () => {
  it("forwards renderer calls once and keeps process-only operations in main", async () => {
    const child = await start();
    const { ipcMain } = await import("electron");
    child.emit("message", { type: "ready" });
    const registered = vi.mocked(ipcMain.on).mock.calls.filter(([name]) => name === "otter:rpc");
    expect(registered).toHaveLength(1);
    const reply = vi.fn();
    const dispatch = registered[0]![1];
    for (const tag of ["desktop:syncAll", "desktop:attachmentBytes"]) {
      dispatch({ reply } as never, {
        _tag: "Request",
        tag,
        id: 1,
        payload: undefined,
        headers: [],
      });
      expect(reply).toHaveBeenLastCalledWith(
        "otter:rpc",
        expect.objectContaining({ exit: expect.objectContaining({ _tag: "Failure" }) }),
      );
    }
    const { invokeBackend } = await import("./backend-host.ts");
    const call = invokeBackend("desktop:syncAll");
    await Promise.resolve();
    expect(child.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "rpc",
        message: expect.objectContaining({ tag: "desktop:syncAll" }),
      }),
    );
    child.emit("message", {
      type: "rpc",
      response: { _tag: "Exit", requestId: 1, exit: { _tag: "Success", value: { ok: true } } },
    });
    await expect(call).resolves.toEqual({ ok: true });
  });

  it("retires the old renderer's streams without cancelling accepted writes on reload", async () => {
    const child = await start();
    const { ipcMain } = await import("electron");
    const { EventEmitter } = await import("node:events");
    child.emit("message", { type: "ready" });
    const dispatch = vi
      .mocked(ipcMain.on)
      .mock.calls.findLast(([name]) => name === "otter:rpc")![1];
    const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false });
    const reply = vi.fn();
    const request = (id: number, tag: string) =>
      dispatch({ sender, reply } as never, { _tag: "Request", id, tag, headers: [], payload: {} });
    request(1, "agent:sessionMessages");
    request(2, "gmail:sendMessage");
    await vi.advanceTimersByTimeAsync(0);
    sender.emit("did-navigate");
    expect(child.postMessage).toHaveBeenCalledWith({
      type: "rpc",
      message: { _tag: "Interrupt", requestId: 1 },
    });
    expect(child.postMessage).not.toHaveBeenCalledWith({
      type: "rpc",
      message: { _tag: "Interrupt", requestId: 2 },
    });
    request(1, "gmail:listAccounts");
    await vi.advanceTimersByTimeAsync(0);
    for (const requestId of [1, 2, 3]) {
      child.emit("message", {
        type: "rpc",
        response: { _tag: "Exit", requestId, exit: { _tag: "Success", value: requestId } },
      });
    }
    expect(reply).toHaveBeenCalledExactlyOnceWith("otter:rpc", {
      _tag: "Exit",
      requestId: 1,
      exit: { _tag: "Success", value: 3 },
    });
  });

  it("reports and restarts a backend that dies while the app runs", async () => {
    const child = await start();
    child.emit("exit", 9);
    expect(fixture.error).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1_000);
    expect(fixture.children).toHaveLength(2);
  });

  it("restarts without reporting a backend terminated from outside the app", async () => {
    const child = await start();
    child.emit("exit", 15);
    expect(fixture.error).not.toHaveBeenCalled();
    expect(fixture.warn).toHaveBeenCalledWith(
      "backend",
      expect.stringContaining("terminated (15)"),
    );
    vi.advanceTimersByTime(1_000);
    expect(fixture.children).toHaveLength(2);
  });

  it("keeps callers waiting through a failed startup and rejects accepted writes only once", async () => {
    const first = await start();
    const { invokeBackend } = await import("./backend-host.ts");
    const reading = invokeBackend("desktop:syncAll");
    first.emit("exit", 1);
    vi.advanceTimersByTime(1_000);
    const second = fixture.children[1]!;
    second.emit("message", { type: "ready", channels: [] });
    await Promise.resolve();
    expect(second.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "rpc", message: expect.objectContaining({ id: 1 }) }),
    );
    second.emit("message", {
      type: "rpc",
      response: { _tag: "Exit", requestId: 1, exit: { _tag: "Success", value: { ok: true } } },
    });
    await expect(reading).resolves.toEqual({ ok: true });
    const write = invokeBackend("gmail:sendMessage", {
      accountId: "demo@otter.example",
      to: "other@otter.example",
      subject: "Delivery",
      body: "Test",
    });
    await Promise.resolve();
    second.emit("exit", 9);
    await expect(write).rejects.toThrow("stopped");
    const retry = invokeBackend("gmail:listAccounts");
    vi.advanceTimersByTime(1_000);
    const replacement = fixture.children[2]!;
    replacement.emit("message", { type: "ready", channels: [] });
    await Promise.resolve();
    expect(replacement.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.objectContaining({ tag: "gmail:sendMessage" }) }),
    );
    expect(replacement.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "rpc", message: expect.objectContaining({ id: 3 }) }),
    );
    replacement.emit("message", {
      type: "rpc",
      response: { _tag: "Exit", requestId: 3, exit: { _tag: "Success", value: [] } },
    });
    await expect(retry).resolves.toEqual([]);
  });

  it("settles queued calls and cancels restarts on quit", async () => {
    const child = await start();
    const { invokeBackend, stopBackend } = await import("./backend-host.ts");
    child.emit("exit", 1);
    const queued = invokeBackend("settings:get");
    stopBackend();
    vi.advanceTimersByTime(30_000);
    await expect(queued).rejects.toThrow("stopped");
    expect(fixture.children).toHaveLength(1);
  });

  it("lets the backend go once the app is quitting, before will-quit", async () => {
    const child = await start();
    fixture.app.emit("before-quit");
    child.emit("exit", 15);
    expect(fixture.error).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(fixture.children).toHaveLength(1);
  });
});

describe("sealing a secret for the backend", () => {
  async function seal(child: Awaited<ReturnType<typeof start>>) {
    child.emit("message", { type: "request", id: 7, kind: "seal", params: { text: "token" } });
    await vi.waitFor(() =>
      expect(child.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "reply" })),
    );
    return vi.mocked(child.postMessage).mock.calls.at(-1)?.[0];
  }

  it("encrypts with the keychain's key", async () => {
    const child = await start();
    expect(await seal(child)).toEqual({
      type: "reply",
      id: 7,
      result: Buffer.from("sealed:token").toString("base64"),
    });
  });

  it("refuses, saying why, without encrypting when the keychain is unavailable", async () => {
    const { SECRETS_UNAVAILABLE } = await import("./backend-protocol.ts");
    fixture.safeStorage.isEncryptionAvailable.mockReturnValue(false);
    const child = await start();
    expect(await seal(child)).toEqual({ type: "reply", id: 7, error: SECRETS_UNAVAILABLE });
    expect(fixture.safeStorage.encryptString).not.toHaveBeenCalled();
  });

  it("refuses a locked keychain before treating stored grants as unreadable", async () => {
    const { SECRETS_UNAVAILABLE } = await import("./backend-protocol.ts");
    fixture.safeStorage.isEncryptionAvailable.mockReturnValue(false);
    const child = await start();
    child.emit("message", {
      type: "request",
      id: 8,
      kind: "unsealMany",
      params: { items: ["sealed"] },
    });
    await vi.waitFor(() =>
      expect(child.postMessage).toHaveBeenCalledWith({
        type: "reply",
        id: 8,
        error: SECRETS_UNAVAILABLE,
      }),
    );
  });

  it("passes on any other encryption failure as it is", async () => {
    fixture.safeStorage.encryptString.mockImplementationOnce(() => {
      throw new Error("Error while encrypting the text provided to safeStorage.encryptString.");
    });
    const child = await start();
    expect(await seal(child)).toEqual({
      type: "reply",
      id: 7,
      error: "Error while encrypting the text provided to safeStorage.encryptString.",
    });
  });
});

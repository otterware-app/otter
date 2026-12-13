// Ported from T3 Code (github.com/pingdotgg/t3code at 055b44919e,
// apps/mobile/src/features/updates/app-updates.test.ts; MIT, see THIRD_PARTY_NOTICES.md).
import { AppState } from "react-native";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  beforeUpdateRestart,
  createAppUpdateDeferral,
  holdUpdateRestart,
  installAppUpdateChecks,
  runAppUpdateCheck,
  type AppUpdateState,
  type AppUpdateClient,
  type AppUpdateEnvironment,
} from "./updates.ts";

vi.mock("expo-updates", () => ({
  isEnabled: true,
  checkForUpdateAsync: vi.fn(),
  fetchUpdateAsync: vi.fn(),
  reloadAsync: vi.fn(),
}));

vi.mock("expo-constants", () => ({ default: { expoConfig: { version: "1.0.0" } } }));

vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  AppState: {
    currentState: "active",
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
  },
}));

function makeUpdateClient(overrides: Partial<AppUpdateClient> = {}): AppUpdateClient {
  return {
    isEnabled: true,
    checkForUpdateAsync: vi.fn(async () => ({
      isAvailable: false,
      isRollBackToEmbedded: false,
    })),
    fetchUpdateAsync: vi.fn(async () => ({
      isNew: true,
      isRollBackToEmbedded: false,
    })),
    reloadAsync: vi.fn(async () => {}),
    ...overrides,
  };
}

function makeUpdateEnvironment(overrides: Partial<AppUpdateEnvironment> = {}): {
  readonly backgroundCallbacks: Array<() => void>;
  readonly environment: AppUpdateEnvironment;
  readonly foregroundStayCallbacks: Array<() => void>;
} {
  const backgroundCallbacks: Array<() => void> = [];
  const foregroundStayCallbacks: Array<() => void> = [];
  return {
    backgroundCallbacks,
    foregroundStayCallbacks,
    environment: {
      confirmInstallNow: vi.fn(async () => true),
      flushPendingWrites: vi.fn(async () => {}),
      isSafeToRestartInBackground: vi.fn(async () => true),
      onNextBackground: vi.fn((apply: () => void, _includeCurrent: boolean) => {
        backgroundCallbacks.push(apply);
      }),
      onForegroundStay: vi.fn((apply: () => void) => {
        foregroundStayCallbacks.push(apply);
      }),
      ...overrides,
    },
  };
}

function makeAvailableUpdateClient(overrides: Partial<AppUpdateClient> = {}): AppUpdateClient {
  return makeUpdateClient({
    checkForUpdateAsync: vi.fn(async () => ({
      isAvailable: true,
      isRollBackToEmbedded: false,
    })),
    ...overrides,
  });
}

function pendingCheck() {
  type Result = Awaited<ReturnType<AppUpdateClient["checkForUpdateAsync"]>>;
  let resolve!: (result: Result) => void;
  const result = new Promise<Result>((finish) => {
    resolve = finish;
  });
  return { client: makeUpdateClient({ checkForUpdateAsync: vi.fn(() => result) }), resolve };
}

describe("runAppUpdateCheck", () => {
  it("flushes pending writes before restarting", async () => {
    const client = makeAvailableUpdateClient();
    const { environment } = makeUpdateEnvironment();

    await runAppUpdateCheck({
      applyMode: "immediate",
      client,
      deferral: createAppUpdateDeferral(),
      environment,
    });

    const flushOrder = vi.mocked(environment.flushPendingWrites).mock.invocationCallOrder[0]!;
    const reloadOrder = vi.mocked(client.reloadAsync).mock.invocationCallOrder[0]!;
    expect(flushOrder).toBeLessThan(reloadOrder);
  });

  it("restarts into an already-downloaded update when the user asks to install", async () => {
    const client = makeUpdateClient();
    const { environment } = makeUpdateEnvironment();
    const deferral = createAppUpdateDeferral();
    deferral.pendingInstall = true;

    await runAppUpdateCheck({ applyMode: "immediate", client, deferral, environment });

    expect(client.checkForUpdateAsync).not.toHaveBeenCalled();
    expect(client.reloadAsync).toHaveBeenCalledOnce();
  });

  it("honors an immediate request that joined an in-flight background check", async () => {
    const { client, resolve: resolveCheck } = pendingCheck();
    const { environment } = makeUpdateEnvironment();
    const deferral = createAppUpdateDeferral();

    const backgroundCheck = runAppUpdateCheck({ client, deferral, environment });
    const manualCheck = runAppUpdateCheck({
      applyMode: "immediate",
      client,
      deferral,
      environment,
    });

    resolveCheck({ isAvailable: true, isRollBackToEmbedded: false });
    await Promise.all([backgroundCheck, manualCheck]);

    expect(client.checkForUpdateAsync).toHaveBeenCalledOnce();
    expect(client.reloadAsync).toHaveBeenCalledOnce();
  });

  it("holds the deferred restart and re-arms when the pre-restart flush fails", async () => {
    const reportError = vi.spyOn(console, "error").mockImplementation(() => {});
    const client = makeAvailableUpdateClient();
    const { backgroundCallbacks, environment } = makeUpdateEnvironment({
      flushPendingWrites: vi.fn(async () => {
        throw new Error("disk full");
      }),
    });
    const deferral = createAppUpdateDeferral();

    await runAppUpdateCheck({ client, deferral, environment });
    backgroundCallbacks[0]!();

    await vi.waitFor(() => expect(backgroundCallbacks).toHaveLength(2));
    expect(client.reloadAsync).not.toHaveBeenCalled();
    expect(deferral.pendingInstall).toBe(true);
    reportError.mockRestore();
  });

  it("keeps a user-requested install for later when the flush fails", async () => {
    const reportError = vi.spyOn(console, "error").mockImplementation(() => {});
    const client = makeAvailableUpdateClient();
    const { backgroundCallbacks, environment } = makeUpdateEnvironment({
      flushPendingWrites: vi.fn(async () => {
        throw new Error("storage unavailable");
      }),
    });
    const deferral = createAppUpdateDeferral();
    const failures: string[] = [];
    const states: AppUpdateState[] = [];

    await runAppUpdateCheck({
      applyMode: "immediate",
      client,
      deferral,
      environment,
      onFailure: (message) => failures.push(message),
      onStateChange: (state) => states.push(state),
    });

    expect(client.reloadAsync).not.toHaveBeenCalled();
    expect(failures).toEqual(["storage unavailable"]);
    expect(states.at(-1)).toBe("ready");
    expect(deferral.pendingInstall).toBe(true);
    expect(backgroundCallbacks).toHaveLength(1);
    reportError.mockRestore();
  });

  it("restarts into the embedded bundle for a rollback directive once the app leaves", async () => {
    const client = makeUpdateClient({
      checkForUpdateAsync: vi.fn(async () => ({
        isAvailable: false,
        isRollBackToEmbedded: true,
      })),
      fetchUpdateAsync: vi.fn(async () => ({
        isNew: false,
        isRollBackToEmbedded: true,
      })),
    });
    const { backgroundCallbacks, environment } = makeUpdateEnvironment();

    await runAppUpdateCheck({ client, deferral: createAppUpdateDeferral(), environment });

    expect(client.fetchUpdateAsync).toHaveBeenCalledOnce();
    expect(client.reloadAsync).not.toHaveBeenCalled();
    backgroundCallbacks[0]!();
    await vi.waitFor(() => expect(client.reloadAsync).toHaveBeenCalledOnce());
    expect(environment.confirmInstallNow).not.toHaveBeenCalled();
  });

  it.each(["ERR_NOT_AVAILABLE_IN_DEV_CLIENT", "ERR_UPDATES_DISABLED"])(
    "treats Expo's %s failure as an unavailable update check",
    async (code) => {
      const reportError = vi.spyOn(console, "error").mockImplementation(() => {});
      const error = Object.assign(new Error("Updates are unavailable"), { code });
      const client = makeUpdateClient({
        checkForUpdateAsync: vi.fn(async () => {
          throw error;
        }),
      });
      const failures: string[] = [];
      const states: AppUpdateState[] = [];

      await runAppUpdateCheck({
        client,
        onFailure: (message) => failures.push(message),
        onStateChange: (state) => states.push(state),
      });

      expect(reportError).not.toHaveBeenCalled();
      expect(failures).toEqual([]);
      expect(states).toEqual(["checking", "idle"]);
      reportError.mockRestore();
    },
  );

  it("coalesces overlapping launch and manual checks", async () => {
    const { client, resolve: resolveCheck } = pendingCheck();
    const manualStates: AppUpdateState[] = [];

    const launchCheck = runAppUpdateCheck({ client });
    const manualCheck = runAppUpdateCheck({
      client,
      onStateChange: (state) => manualStates.push(state),
    });

    expect(client.checkForUpdateAsync).toHaveBeenCalledOnce();
    expect(manualStates).toEqual(["checking"]);

    resolveCheck({
      isAvailable: false,
      isRollBackToEmbedded: false,
    });
    await Promise.all([launchCheck, manualCheck]);

    expect(manualStates).toEqual(["checking", "current"]);

    await runAppUpdateCheck({ client });
    expect(client.checkForUpdateAsync).toHaveBeenCalledTimes(2);
  });

  it("publishes the in-flight check before a state callback can re-enter", async () => {
    const { client, resolve: resolveCheck } = pendingCheck();
    const reentrantStates: AppUpdateState[] = [];
    let reentrantCheck: Promise<void> | undefined;
    let didReenter = false;

    const initialCheck = runAppUpdateCheck({
      client,
      onStateChange: (state) => {
        if (state !== "checking" || didReenter) return;
        didReenter = true;
        reentrantCheck = runAppUpdateCheck({
          client,
          onStateChange: (reentrantState) => reentrantStates.push(reentrantState),
        });
      },
    });

    expect(client.checkForUpdateAsync).toHaveBeenCalledOnce();
    expect(reentrantCheck).toBeDefined();
    expect(reentrantStates).toEqual(["checking"]);

    resolveCheck({
      isAvailable: false,
      isRollBackToEmbedded: false,
    });
    await Promise.all([initialCheck, reentrantCheck]);

    expect(client.checkForUpdateAsync).toHaveBeenCalledOnce();
    expect(reentrantStates).toEqual(["checking", "current"]);
  });
});

describe("installAppUpdateChecks", () => {
  it("checks once at launch and stops listening for foregrounds when disposed", () => {
    const remove = vi.fn();
    vi.mocked(AppState.addEventListener).mockReturnValueOnce({ remove });
    const client = makeUpdateClient();

    const dispose = installAppUpdateChecks(client);
    expect(client.checkForUpdateAsync).toHaveBeenCalledOnce();
    dispose();

    expect(remove).toHaveBeenCalledOnce();
  });

  it("ignores an already-queued foreground callback after disposal", () => {
    const appState = AppState as { currentState: string };
    appState.currentState = "background";
    let active!: () => void;
    vi.mocked(AppState.addEventListener).mockImplementationOnce((_type, notify) => {
      active = () => (notify as (state: string) => void)("active");
      return { remove: vi.fn() };
    });
    const client = makeUpdateClient();
    const dispose = installAppUpdateChecks(client, createAppUpdateDeferral());
    dispose();
    appState.currentState = "active";
    active();
    expect(client.checkForUpdateAsync).not.toHaveBeenCalled();
  });
});

describe("what holds a restart", () => {
  it("saves what the app registered before restarting into the update", async () => {
    const client = makeAvailableUpdateClient();
    const save = vi.fn(async () => {});
    const forget = beforeUpdateRestart(save);

    await runAppUpdateCheck({
      applyMode: "immediate",
      client,
      deferral: createAppUpdateDeferral(),
    });
    forget();

    expect(save).toHaveBeenCalledOnce();
    const saveOrder = save.mock.invocationCallOrder[0]!;
    const reloadOrder = vi.mocked(client.reloadAsync).mock.invocationCallOrder[0]!;
    expect(saveOrder).toBeLessThan(reloadOrder);
  });

  it("waits for the next time the app leaves while something is busy", async () => {
    const appState = AppState as { currentState: string };
    appState.currentState = "background";
    let busy = true;
    const release = holdUpdateRestart(() => busy);
    const client = makeAvailableUpdateClient();
    const listeners: Array<(state: string) => void> = [];
    vi.mocked(AppState.addEventListener).mockImplementation((_type, listener) => {
      listeners.push(listener as (state: string) => void);
      return { remove: vi.fn() };
    });

    await runAppUpdateCheck({ client, deferral: createAppUpdateDeferral() });
    // Leaving (already left), staying in front for long, and leaving again after the hold.
    await vi.waitFor(() => expect(listeners).toHaveLength(3));
    expect(client.reloadAsync).not.toHaveBeenCalled();

    busy = false;
    listeners[2]!("background");
    await vi.waitFor(() => expect(client.reloadAsync).toHaveBeenCalledOnce());

    release();
    appState.currentState = "active";
    vi.mocked(AppState.addEventListener).mockReset();
    vi.mocked(AppState.addEventListener).mockImplementation(() => ({ remove: vi.fn() }));
  });

  it("checks an app launched in the background once it's opened", () => {
    const appState = AppState as { currentState: string };
    appState.currentState = "background";
    let listener: ((state: string) => void) | undefined;
    vi.mocked(AppState.addEventListener).mockImplementationOnce((_type, next) => {
      listener = next as (state: string) => void;
      return { remove: vi.fn() };
    });
    const client = makeUpdateClient();

    const dispose = installAppUpdateChecks(client, createAppUpdateDeferral());
    expect(client.checkForUpdateAsync).not.toHaveBeenCalled();
    appState.currentState = "active";
    listener!("active");
    expect(client.checkForUpdateAsync).toHaveBeenCalledOnce();
    dispose();
  });
});

describe("update lifetimes", () => {
  it("installs when the manual request arrives just after ready is announced", async () => {
    const client = makeAvailableUpdateClient();
    const deferral = createAppUpdateDeferral();
    const { environment } = makeUpdateEnvironment();
    let manual: Promise<void> | undefined;
    await runAppUpdateCheck({
      client,
      environment,
      deferral,
      onStateChange(state) {
        if (state === "ready") {
          queueMicrotask(() => {
            manual = runAppUpdateCheck({ client, environment, deferral, applyMode: "immediate" });
          });
        }
      },
    });
    expect(manual).toBeDefined();
    await manual;
    expect(client.checkForUpdateAsync).toHaveBeenCalledOnce();
    expect(client.fetchUpdateAsync).toHaveBeenCalledOnce();
    expect(client.reloadAsync).toHaveBeenCalledOnce();
  });

  it("drops the prompt if a background restart wins while it is open", async () => {
    const client = makeAvailableUpdateClient();
    const deferral = createAppUpdateDeferral();
    let choose!: (install: boolean) => void;
    const decision = new Promise<boolean>((resolve) => {
      choose = resolve;
    });
    const { environment, backgroundCallbacks, foregroundStayCallbacks } = makeUpdateEnvironment({
      confirmInstallNow: () => decision,
    });
    await runAppUpdateCheck({ client, deferral, environment });
    foregroundStayCallbacks[0]!();
    backgroundCallbacks[0]!();
    await vi.waitFor(() => expect(deferral.pendingInstall).toBe(false));
    choose(true);
    await Promise.resolve();
    expect(client.reloadAsync).toHaveBeenCalledOnce();
    expect(environment.flushPendingWrites).toHaveBeenCalledOnce();
  });

  it("only coalesces checks in the same app lifetime", async () => {
    const first = makeUpdateClient();
    const second = makeUpdateClient();
    await Promise.all(
      [first, second].map((client) =>
        runAppUpdateCheck({
          client,
          deferral: createAppUpdateDeferral(),
        }),
      ),
    );
    expect(first.checkForUpdateAsync).toHaveBeenCalledOnce();
    expect(second.checkForUpdateAsync).toHaveBeenCalledOnce();
  });

  it("ignores a late result after disposal, even when the update service has restarted", async () => {
    const { client, resolve } = pendingCheck();
    const deferral = createAppUpdateDeferral();
    const second = makeUpdateClient();
    const dispose = installAppUpdateChecks(client, deferral);
    dispose();
    const stop = installAppUpdateChecks(second, deferral);
    resolve({ isAvailable: true, isRollBackToEmbedded: false });
    await runAppUpdateCheck({ client: second, deferral });
    stop();
    dispose();
    expect(second.checkForUpdateAsync).toHaveBeenCalledOnce();
    expect(client.fetchUpdateAsync).not.toHaveBeenCalled();
    expect(deferral.pendingInstall).toBe(false);
  });

  it("does not arm a deferred restart when an update observer disposes the app", async () => {
    const client = makeAvailableUpdateClient();
    const deferral = createAppUpdateDeferral();
    const dispose = installAppUpdateChecks(client, deferral);
    await runAppUpdateCheck({
      client,
      deferral,
      onStateChange(state) {
        if (state === "ready") dispose();
      },
    });
    expect(deferral.deferred).toBeUndefined();
    expect(deferral.pendingInstall).toBe(false);
    expect(client.reloadAsync).not.toHaveBeenCalled();
  });

  it("removes pending restart listeners and the foreground timer on disposal", async () => {
    vi.useFakeTimers();
    const remove = vi.fn();
    const listeners: Array<(state: string) => void> = [];
    const watch = vi.mocked(AppState.addEventListener).mockImplementation((_event, listener) => {
      listeners.push(listener as (state: string) => void);
      return { remove };
    });
    const client = makeAvailableUpdateClient();
    const deferral = createAppUpdateDeferral();
    const dispose = installAppUpdateChecks(client, deferral);
    try {
      await runAppUpdateCheck({ client, deferral });
      expect(deferral.pendingInstall).toBe(true);
      dispose();
      dispose();
      for (const listener of listeners) listener("active");
      expect(remove).toHaveBeenCalledTimes(3);
      expect(vi.getTimerCount()).toBe(0);
      expect(deferral.pendingInstall).toBe(false);
    } finally {
      vi.useRealTimers();
      watch.mockImplementation(() => ({ remove: vi.fn() }));
    }
  });

  it("never restarts after disposal while a draft is still saving", async () => {
    const appState = AppState as { currentState: string };
    const listeners = new Set<(state: string) => void>();
    const watch = vi.mocked(AppState.addEventListener).mockImplementation((_event, listener) => {
      const notify = listener as (state: string) => void;
      listeners.add(notify);
      return {
        remove: () => {
          listeners.delete(notify);
        },
      };
    });
    let finish!: () => void;
    const save = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const forget = beforeUpdateRestart(save);
    const client = makeAvailableUpdateClient();
    const deferral = createAppUpdateDeferral();
    const dispose = installAppUpdateChecks(client, deferral);
    try {
      await runAppUpdateCheck({ client, deferral });
      appState.currentState = "background";
      for (const listener of Array.from(listeners)) listener("background");
      await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
      dispose();
      finish();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(client.reloadAsync).not.toHaveBeenCalled();
      expect(listeners.size).toBe(0);
      expect(deferral.installInProgress).toBe(false);
      expect(deferral.pendingInstall).toBe(false);
    } finally {
      forget();
      dispose();
      appState.currentState = "active";
      watch.mockImplementation(() => ({ remove: vi.fn() }));
    }
  });

  it("defers even a manual install if a call starts during the save", async () => {
    const deferral = createAppUpdateDeferral();
    const client = makeAvailableUpdateClient();
    let busy = false;
    const release = holdUpdateRestart(() => busy);
    const { environment, backgroundCallbacks } = makeUpdateEnvironment({
      flushPendingWrites: vi
        .fn()
        .mockImplementationOnce(async () => {
          busy = true;
        })
        .mockResolvedValue(undefined),
    });
    try {
      await runAppUpdateCheck({ client, deferral, environment, applyMode: "immediate" });
      expect(client.reloadAsync).not.toHaveBeenCalled();
      expect(deferral.pendingInstall).toBe(true);
      busy = false;
      backgroundCallbacks[0]!();
      await vi.waitFor(() => expect(client.reloadAsync).toHaveBeenCalledOnce());
    } finally {
      release();
    }
  });
});

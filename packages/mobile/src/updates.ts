// Ported from T3 Code (github.com/pingdotgg/t3code at 055b44919e,
// apps/mobile/src/features/updates/app-updates.ts; MIT, see THIRD_PARTY_NOTICES.md).
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import Constants from "expo-constants";
import * as Updates from "expo-updates";
// A namespace import would evaluate react-native's getters for native modules this app lacks.
import { Alert, AppState } from "react-native";
import { useEffect, useRef, useState } from "react";

import { attempt } from "@otter/shared/effects";

export type AppUpdateState =
  | "idle"
  | "checking"
  | "downloading"
  | "ready"
  | "restarting"
  | "current";

export type AppUpdateClient = {
  readonly isEnabled: boolean;
  readonly checkForUpdateAsync: () => Promise<{
    readonly isAvailable: boolean;
    readonly isRollBackToEmbedded: boolean;
  }>;
  readonly fetchUpdateAsync: () => Promise<{
    readonly isNew: boolean;
    readonly isRollBackToEmbedded: boolean;
  }>;
  readonly reloadAsync: () => Promise<void>;
};

export type AppUpdateEnvironment = {
  readonly confirmInstallNow: () => Promise<boolean>;
  readonly flushPendingWrites: () => Promise<void>;
  /** Asked again after the flush: still in the background, and nothing holds the restart. */
  readonly isSafeToRestartInBackground: () => Promise<boolean>;
  /** `includeCurrent`: already in the background counts. Off after a failure, so it can't retry in a loop. */
  readonly onNextBackground: (apply: () => void, includeCurrent: boolean) => void | (() => void);
  readonly onForegroundStay: (apply: () => void) => void | (() => void);
};

export type AppUpdateDeferral = {
  pendingInstall: boolean;
  installInProgress: boolean;
  check?: InFlightCheck;
  deferred?: AbortController;
};

export function createAppUpdateDeferral(): AppUpdateDeferral {
  return { pendingInstall: false, installInProgress: false };
}

const appUpdateDeferral = createAppUpdateDeferral();

type AppUpdateCheckOptions = {
  readonly applyMode?: "background" | "immediate";
  readonly client?: AppUpdateClient;
  readonly deferral?: AppUpdateDeferral;
  readonly environment?: AppUpdateEnvironment;
  readonly onFailure?: (message: string) => void;
  readonly onStateChange?: (state: AppUpdateState) => void;
};

type UpdateContext = {
  client: AppUpdateClient;
  deferral: AppUpdateDeferral;
  environment: AppUpdateEnvironment;
};

type Progress = {
  listeners: Set<AppUpdateCheckOptions>;
  immediate: boolean;
  state?: AppUpdateState;
  failure?: string;
};

type InFlightCheck = {
  progress: Progress;
  task: Effect.Effect<void>;
  controller: AbortController;
};

const HIDDEN_UPDATE_TAP_COUNT = 5;
const UNAVAILABLE_ERROR_CODES = new Set([
  "ERR_NOT_AVAILABLE_IN_DEV_CLIENT",
  "ERR_UPDATES_DISABLED",
]);
const FOREGROUND_RECHECK_AFTER_MS = 15 * 60 * 1000;
const INSTALL_PROMPT_AFTER_MS = 30 * 60 * 1000;

const savers = new Set<() => unknown>();
const holds = new Set<() => boolean>();

/** Runs before an update restarts the app, which loses what's only in memory: save it here. */
export function beforeUpdateRestart(save: () => unknown): () => void {
  savers.add(save);
  return () => savers.delete(save);
}

/** While `busy` says so (a call), an update waits for the next time the app leaves to restart it. */
export function holdUpdateRestart(busy: () => boolean): () => void {
  holds.add(busy);
  return () => holds.delete(busy);
}

/** A development build's launcher says updates are enabled, but its update calls fail. */
function isAppUpdateCheckAvailable(client: Pick<AppUpdateClient, "isEnabled"> = Updates) {
  return client.isEnabled && !(typeof __DEV__ !== "undefined" && __DEV__);
}

function registerHiddenUpdateTap(count: number): { nextCount: number; shouldCheck: boolean } {
  const nextCount = count + 1;
  if (nextCount >= HIDDEN_UPDATE_TAP_COUNT) return { nextCount: 0, shouldCheck: true };
  return { nextCount, shouldCheck: false };
}

function setState(progress: Progress | undefined, state: AppUpdateState) {
  if (!progress) return;
  progress.state = state;
  // A listener joining from inside a notification gets the current state via replay.
  for (const listener of Array.from(progress.listeners)) listener.onStateChange?.(state);
}

function startCheck(context: UpdateContext): InFlightCheck {
  const progress: Progress = { listeners: new Set(), immediate: false };
  // Retire the shared work before returning to Promise observers. A manual request
  // queued by "ready" must see the pending install, not join an already-finished check.
  const task = perform(context, progress).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        if (context.deferral.check?.progress === progress) context.deferral.check = undefined;
      }),
    ),
  );
  return {
    progress,
    controller: new AbortController(),
    task: Effect.runSync(Effect.cached(task)),
  };
}

export async function runAppUpdateCheck(options: AppUpdateCheckOptions = {}): Promise<void> {
  const client = options.client ?? Updates;
  if (!isAppUpdateCheckAvailable(client)) return;
  const deferral = options.deferral ?? appUpdateDeferral;
  const environment = options.environment ?? defaultEnvironment;
  const { progress, task, controller } = (deferral.check ??= startCheck({
    client,
    deferral,
    environment,
  }));
  progress.immediate ||= options.applyMode === "immediate";
  progress.listeners.add(options);
  try {
    if (progress.failure) options.onFailure?.(progress.failure);
    if (progress.state) options.onStateChange?.(progress.state);
    await Effect.runPromise(task, { signal: controller.signal });
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    progress.listeners.delete(options);
  }
}

const perform = Effect.fn("Mobile.checkForUpdates")(function* (
  context: UpdateContext,
  progress: Progress,
) {
  const { client, deferral } = context;
  if (deferral.installInProgress) return;
  if (!deferral.pendingInstall) {
    setState(progress, "checking");
    const check = yield* Effect.result(attempt(() => client.checkForUpdateAsync()));
    if (Result.isFailure(check)) {
      reportFailure(check.failure, "Couldn't check for updates.", progress);
      setState(progress, "idle");
      return;
    }
    // A rollback is neither available nor new, but still needs to download and restart.
    if (!check.success.isAvailable && !check.success.isRollBackToEmbedded) {
      setState(progress, "current");
      return;
    }

    setState(progress, "downloading");
    const fetched = yield* Effect.result(attempt(() => client.fetchUpdateAsync()));
    if (Result.isFailure(fetched)) {
      reportFailure(fetched.failure, "Couldn't download the update.", progress);
      setState(progress, "idle");
      return;
    }
    if (!fetched.success.isNew && !fetched.success.isRollBackToEmbedded) {
      setState(progress, "current");
      return;
    }
  }

  if (!progress.immediate) setState(progress, "ready");
  if (progress.immediate) {
    deferral.deferred?.abort();
    if ((yield* install(context, "immediate", progress)) === "done") return;
  } else if (deferral.pendingInstall) return;
  // An observer can dispose the app synchronously in response to "ready".
  if (deferral.check?.progress === progress) deferInstall(context, !progress.immediate);
});

const install = Effect.fn("Mobile.installUpdate")(function* (
  { client, environment, deferral }: UpdateContext,
  mode: "background" | "immediate",
  progress?: Progress,
) {
  if (deferral.installInProgress) return "later" as const;
  deferral.installInProgress = true;
  setState(progress, "restarting");

  const flushed = yield* Effect.result(attempt(() => environment.flushPendingWrites()));
  if (Result.isFailure(flushed))
    reportFailure(flushed.failure, "Couldn't save before restarting.", progress);
  const safe =
    mode === "immediate" ||
    (yield* attempt(() => environment.isSafeToRestartInBackground()).pipe(
      Effect.orElseSucceed(() => false),
    ));
  if (Result.isFailure(flushed) || !safe || held()) {
    deferral.installInProgress = false;
    setState(progress, "ready");
    return "later" as const;
  }

  const reloaded = yield* Effect.result(attempt(() => client.reloadAsync()));
  deferral.pendingInstall = false;
  if (Result.isFailure(reloaded)) {
    deferral.installInProgress = false;
    reportFailure(reloaded.failure, "Downloaded, but couldn't restart the app.", progress);
    setState(progress, "idle");
  }
  return "done" as const;
});

function waitFor(register: (apply: () => void) => void | (() => void)) {
  return Effect.callback<void>((resume) => {
    const remove = register(() => resume(Effect.void));
    if (remove) return Effect.sync(remove);
  });
}

function deferInstall(context: UpdateContext, includeCurrent: boolean) {
  const { deferral, environment } = context;
  const controller = new AbortController();
  deferral.deferred = controller;
  deferral.pendingInstall = true;

  const background = Effect.gen(function* () {
    while (true) {
      yield* waitFor((apply) => environment.onNextBackground(apply, includeCurrent));
      // A save failure or a busy call waits for another transition, even if still backgrounded.
      includeCurrent = false;
      if ((yield* install(context, "background")) === "done") return;
    }
  });
  const prompt = Effect.gen(function* () {
    yield* waitFor((apply) => environment.onForegroundStay(apply));
    const accepted = yield* attempt(() => environment.confirmInstallNow()).pipe(
      Effect.orElseSucceed(() => false),
    );
    if (!accepted || (yield* install(context, "immediate")) === "later") return yield* Effect.never;
  });
  Effect.runFork(
    Effect.raceFirst(background, prompt).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (deferral.deferred === controller) deferral.deferred = undefined;
        }),
      ),
    ),
    { signal: controller.signal },
  );
}

const held = () => [...holds].some((busy) => busy());

async function confirmInstallNow(): Promise<boolean> {
  // Not in the middle of a call or a send: it installs when the app leaves.
  if (held()) return false;
  return new Promise((resolve) => {
    Alert.alert(
      "Update ready",
      "A new version is downloaded, and installs by itself the next time you leave the app. Install it now instead?",
      [
        { text: "Later", style: "cancel", onPress: () => resolve(false) },
        { text: "Install Now", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

async function flushPendingWrites(): Promise<void> {
  const results = await Promise.allSettled([...savers].map(async (save) => save()));
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

async function isSafeToRestartInBackground(): Promise<boolean> {
  return AppState.currentState === "background";
}

function onNextBackground(apply: () => void, includeCurrent: boolean) {
  const subscription = AppState.addEventListener("change", (state) => {
    if (state !== "background") return;
    subscription.remove();
    apply();
  });
  if (includeCurrent && AppState.currentState === "background") {
    subscription.remove();
    apply();
  }
  return () => subscription.remove();
}

/** iOS's brief inactive states (the app switcher) leave the timer running. */
function onForegroundStay(apply: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const arm = () => {
    if (disposed) return;
    timer ??= setTimeout(() => {
      disposed = true;
      subscription.remove();
      apply();
    }, INSTALL_PROMPT_AFTER_MS);
  };
  const disarm = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "active") arm();
    else if (state === "background") disarm();
  });
  if (AppState.currentState === "active") arm();
  return () => {
    disposed = true;
    disarm();
    subscription.remove();
  };
}

const defaultEnvironment: AppUpdateEnvironment = {
  confirmInstallNow,
  flushPendingWrites,
  isSafeToRestartInBackground,
  onNextBackground,
  onForegroundStay,
};

function reportFailure(error: Error, fallback: string, progress?: Progress) {
  if (isUnavailableError(error) || isUnavailableError(error.cause)) return;
  console.error(`App update: ${fallback}`, error);
  if (!progress) return;
  progress.failure = error.message || fallback;
  for (const listener of Array.from(progress.listeners)) listener.onFailure?.(progress.failure);
}

function isUnavailableError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return typeof error.code === "string" && UNAVAILABLE_ERROR_CODES.has(error.code);
}

/**
 * For the app's lifetime: a check at launch, and again on coming back after a while in the
 * background. An app launched in the background (a background refresh) checks once it's opened.
 */
export function installAppUpdateChecks(
  client: AppUpdateClient = Updates,
  deferral: AppUpdateDeferral = appUpdateDeferral,
): () => void {
  if (!isAppUpdateCheckAvailable(client)) return () => undefined;
  let disposed = false;
  // 0: long ago, so opening the app checks.
  let backgroundedAt: number | null = AppState.currentState === "background" ? 0 : null;
  if (backgroundedAt === null) void runAppUpdateCheck({ client, deferral });
  const subscription = AppState.addEventListener("change", (state) => {
    if (disposed) return;
    if (state === "background") {
      backgroundedAt ??= Date.now();
      return;
    }
    if (state !== "active") return;
    const recheck =
      !deferral.pendingInstall &&
      backgroundedAt !== null &&
      Date.now() - backgroundedAt >= FOREGROUND_RECHECK_AFTER_MS;
    backgroundedAt = null;
    if (recheck) void runAppUpdateCheck({ client, deferral });
  });
  return () => {
    if (disposed) return;
    disposed = true;
    subscription.remove();
    deferral.check?.controller.abort();
    deferral.deferred?.abort();
    deferral.check = undefined;
    deferral.deferred = undefined;
    deferral.pendingInstall = false;
    deferral.installInProgress = false;
  };
}

/**
 * Settings' version row: the version, and when the app runs an update, when that was published.
 * Five taps check for an update and restart into it, saying how it goes in place of the version.
 */
export function useVersionRow(): { value: string; onPress?: () => void } {
  const [state, setState] = useState<AppUpdateState>("idle");
  const checking = useRef(false);
  const taps = useRef(0);
  useEffect(() => {
    if (state !== "current") return;
    const timer = setTimeout(() => setState("idle"), 3000);
    return () => clearTimeout(timer);
  }, [state]);

  async function check() {
    if (checking.current) return;
    checking.current = true;
    try {
      await runAppUpdateCheck({
        applyMode: "immediate",
        onFailure: (message) => Alert.alert("Update failed", message),
        onStateChange: setState,
      });
    } finally {
      checking.current = false;
    }
  }

  const status = STATUS[state];
  return {
    value: status ?? versionLabel(),
    onPress: isAppUpdateCheckAvailable()
      ? () => {
          if (checking.current) return;
          const tap = registerHiddenUpdateTap(taps.current);
          taps.current = tap.nextCount;
          if (tap.shouldCheck) void check();
        }
      : undefined,
  };
}

const STATUS: Record<AppUpdateState, string | undefined> = {
  idle: undefined,
  checking: "Checking…",
  downloading: "Downloading…",
  ready: "Update ready",
  restarting: "Restarting…",
  current: "Up to date",
};

function versionLabel(): string {
  const version = Constants.expoConfig?.version ?? "0";
  const published = Updates.isEmbeddedLaunch ? null : Updates.createdAt;
  if (!published) return version;
  const when = published.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return `${version} · ${when}`;
}

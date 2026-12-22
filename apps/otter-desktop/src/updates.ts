import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { attempt, evaluate } from "@otter/shared/effects";
import { app, ipcMain } from "electron";
import electronUpdater from "electron-updater";
import * as fs from "node:fs";
import * as path from "node:path";

import { UPDATE_STATE_CHANNEL, type UpdateState, type UpdateChannel } from "@otter/contracts";
import { releaseChannel, versionMatchesChannel } from "@otter/shared/release-channel";

import { broadcast } from "./ipc.ts";
import { logger } from "./logger.ts";
import { hostOS } from "./os/index.ts";
import { rememberWindowsForUpdate } from "./windows/main-window.ts";

const { autoUpdater } = electronUpdater;

const STARTUP_DELAY_MS = 15_000;
const POLL_INTERVAL_MS = 4 * 60 * 60_000;
const RELEASES_URL = "https://github.com/otterware-app/otter/releases";

let state: UpdateState = {
  status: "idle",
  channel: releaseChannel(app.getVersion()),
  currentVersion: app.getVersion(),
  availableVersion: null,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  manualDownloadUrl: null,
};

function setState(patch: Partial<UpdateState>): UpdateState {
  state = { ...state, ...patch };
  broadcast(UPDATE_STATE_CHANNEL, state);
  return state;
}

function disabledReason(): string | null {
  if (process.env.OTTER_DISABLE_AUTO_UPDATE === "1") return "Updates are turned off.";
  if (!app.isPackaged) return "Updates only run in packaged builds.";
  if (!fs.existsSync(path.join(process.resourcesPath, "app-update.yml"))) {
    return "This build has no update feed.";
  }
  return null;
}

function isSignatureError(err: Error): boolean {
  return /code signature|code requirement/i.test(err.message);
}

function describeError(err: Error): string {
  if (isSignatureError(err)) {
    return "This copy of Otter isn't signed, so macOS won't install updates into it. Download the new version instead.";
  }
  if (/net::ERR_/.test(err.message)) return "Couldn't reach GitHub. Otter will try again later.";
  const firstLine = err.message.split("\n")[0] ?? "";
  return firstLine.length > 160 ? `${firstLine.slice(0, 160)}…` : firstLine;
}

const check = Effect.gen(function* () {
  if (["disabled", "checking", "downloading"].includes(state.status)) return state;
  if (state.status === "downloaded" || state.manualDownloadUrl) return state;
  setState({ status: "checking", message: null });
  yield* attempt(() => autoUpdater.checkForUpdates()).pipe(
    Effect.catch((err) =>
      Effect.sync(() => {
        if (state.status === "checking") {
          logger.warn("updates", "Update check failed", err);
          setState({ status: "error", message: describeError(err) });
        }
      }),
    ),
  );
  return state;
});

const download = Effect.gen(function* () {
  const failed = state.status === "error" && state.availableVersion && !state.manualDownloadUrl;
  if (state.status !== "available" && !failed) return state;
  setState({ status: "downloading", downloadPercent: 0, message: null });
  yield* attempt(() => autoUpdater.downloadUpdate()).pipe(
    Effect.catch((err) =>
      Effect.sync(() => {
        logger.warn("updates", "Update download failed", err);
        setState({ status: "error", message: describeError(err) });
      }),
    ),
  );
  return state;
});

function configureChannel(channel: UpdateChannel): void {
  // Setting channel also enables downgrades in electron-updater: set it back
  // explicitly. A saved channel switch must still work after a failed check
  // or a restart, including returning from nightly to an older stable build.
  autoUpdater.channel = channel === "nightly" ? "nightly" : "latest";
  autoUpdater.allowPrerelease = channel === "nightly";
  autoUpdater.allowDowngrade =
    channel === "nightly" || releaseChannel(app.getVersion()) !== channel;
}

const setChannel = Effect.fnUntraced(function* (channel: unknown) {
  if (channel !== "stable" && channel !== "nightly")
    return yield* Effect.fail(new Error("Unknown update channel."));
  if (state.status === "disabled" || channel === state.channel) return state;
  if (["checking", "available", "downloading", "downloaded"].includes(state.status)) {
    return yield* Effect.fail(new Error("Finish the current update before changing channels."));
  }
  yield* evaluate(() =>
    fs.writeFileSync(
      path.join(app.getPath("userData"), "update-channel.json"),
      JSON.stringify(channel),
    ),
  );
  configureChannel(channel);
  setState({
    channel,
    status: "idle",
    availableVersion: null,
    downloadPercent: null,
    checkedAt: null,
    message: null,
    manualDownloadUrl: null,
  });
  return yield* check;
});

export function initUpdates(): void {
  try {
    const chosen: unknown = JSON.parse(
      fs.readFileSync(path.join(app.getPath("userData"), "update-channel.json"), "utf8"),
    );
    if (chosen === "stable" || chosen === "nightly") state.channel = chosen;
  } catch {
    // First launch, or an invalid preference: follow the installed build.
  }
  ipcMain.handle("updates:getState", () => state);
  ipcMain.handle("updates:check", () => Effect.runPromise(check));
  ipcMain.handle("updates:setChannel", (_event, channel: unknown) =>
    Effect.runPromise(setChannel(channel)),
  );
  ipcMain.handle("updates:download", () => Effect.runPromise(download));
  ipcMain.handle("updates:install", () => {
    if (
      state.status !== "downloaded" ||
      !state.availableVersion ||
      !versionMatchesChannel(state.availableVersion, state.channel)
    )
      return;
    logger.info("updates", "Restarting to install", { version: state.availableVersion });
    rememberWindowsForUpdate();
    autoUpdater.quitAndInstall(true, true);
  });

  const reason = disabledReason();
  if (reason) {
    setState({ status: "disabled", message: reason });
    return;
  }

  autoUpdater.logger = null;
  // Validate the offered version's channel before starting its download.
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = hostOS.installsUpdatesOnQuit;
  configureChannel(state.channel);

  autoUpdater.on("update-available", (info) => {
    if (!versionMatchesChannel(info.version, state.channel)) {
      logger.warn("updates", "Ignoring an update from another channel", {
        version: info.version,
        channel: state.channel,
      });
      setState({ status: "up-to-date", availableVersion: null, checkedAt: Date.now() });
      return;
    }
    setState({
      status: "available",
      availableVersion: info.version,
      downloadPercent: 0,
      checkedAt: Date.now(),
    });
    Effect.runFork(download);
  });
  autoUpdater.on("update-not-available", () => {
    setState({ status: "up-to-date", availableVersion: null, checkedAt: Date.now() });
  });
  autoUpdater.on("download-progress", (progress) => {
    const percent = Math.floor(progress.percent);
    if (state.downloadPercent == null || percent - state.downloadPercent >= 5) {
      setState({ status: "downloading", downloadPercent: percent });
    }
  });
  autoUpdater.on("update-downloaded", (info) => {
    if (!versionMatchesChannel(info.version, state.channel)) return;
    setState({ status: "downloaded", availableVersion: info.version, downloadPercent: 100 });
  });
  autoUpdater.on("error", (err) => {
    if (/No published versions/i.test(err.message)) {
      setState({ status: "up-to-date", availableVersion: null, checkedAt: Date.now() });
      return;
    }
    logger.warn("updates", "Updater error", err);
    setState({
      status: "error",
      message: describeError(err),
      manualDownloadUrl:
        isSignatureError(err) && state.availableVersion
          ? `${RELEASES_URL}/tag/v${state.availableVersion}`
          : state.manualDownloadUrl,
    });
  });

  const startup = Effect.runFork(Effect.delay(check, STARTUP_DELAY_MS));
  const polling = Effect.runFork(
    Effect.sync(() => {
      Effect.runFork(check);
    }).pipe(Effect.repeat(Schedule.fixed(POLL_INTERVAL_MS)), Effect.delay(POLL_INTERVAL_MS)),
  );
  app.once("will-quit", () => {
    startup.interruptUnsafe();
    polling.interruptUnsafe();
  });
}

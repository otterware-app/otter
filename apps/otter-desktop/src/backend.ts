import * as Effect from "effect/Effect";
import { DEMO_AGENTS_ENV, DEMO_MAILBOXES_ENV } from "@otter/contracts/demo";
import { devDataFrom } from "@otter/contracts/dev-data";
import {
  addDemoAgents,
  addDemoMailboxes,
  type Core,
  onSettingsChanged,
  startCore,
} from "@otter/core";
import { errorReportOptions, reportLog, SENTRY_DSN } from "@otter/shared/error-reports";

import { appInfo, type ToBackend } from "./backend-protocol.ts";
import { desktopExtensions } from "./extensions.ts";
import { backendOperations } from "./handlers/backend.ts";
import { ignoreClosedStdio, logger, reportLogsTo, sendLogsTo } from "./logger.ts";
import { postToMain, settleRequest, tellMain } from "./main-link.ts";
import {
  closeDesktopDatabase,
  desktopPlatform,
  resumeListeners,
  setDesktopPresence,
} from "./platform.ts";
import { closeMcpServer, serverUrl } from "./services/agent/mcp-server.ts";

ignoreClosedStdio();
sendLogsTo((level, scope, message, data) => tellMain({ kind: "log", level, scope, message, data }));

let sentryReady: Promise<typeof import("@sentry/electron/utility") | null> = Promise.resolve(null);
if (appInfo().errorReports) {
  sentryReady = import("@sentry/electron/utility").then((Sentry) => {
    Sentry.init({
      ...errorReportOptions({
        dsn: SENTRY_DSN.desktop,
        version: appInfo().version,
        environment: "",
      }),
      integrations: (defaults) =>
        defaults.filter(({ name }) => name !== "Console" && name !== "LocalVariables"),
    });
    reportLogsTo(reportLog);
    return Sentry;
  });
}

async function start(): Promise<Core> {
  const { platform, extensions } = await services();
  const core = await startCore(platform, extensions, { operations: backendOperations });
  const offSettings = onSettingsChanged((settings, patch) =>
    tellMain({ kind: "settings", settings, patch }),
  );
  const demo = process.env[DEMO_MAILBOXES_ENV];
  if (demo && !appInfo().packaged) {
    await addDemoMailboxes(demo).catch((error: unknown) =>
      logger.error("backend", "Couldn't add the demo mailboxes", error),
    );
  }
  const agents = process.env[DEMO_AGENTS_ENV];
  if (agents && !appInfo().packaged) {
    void addDemoAgents(core, agents).catch((error: unknown) =>
      logger.error("backend", "Couldn't connect the demo agents", error),
    );
  }
  postToMain({ type: "ready", channels: core.channels() });
  const startup = Effect.runFork(
    serverUrl.pipe(
      Effect.delay(500),
      Effect.catch((error) =>
        Effect.sync(() => logger.error("backend", "MCP server failed to start", error)),
      ),
    ),
  );
  return {
    ...core,
    shutdown: async () => {
      startup.interruptUnsafe();
      offSettings();
      try {
        await closeMcpServer();
      } finally {
        await core.shutdown();
      }
    },
  };
}

/**
 * `pnpm dev:desktop:fake` signs in to made-up services instead of Google's and Microsoft's, and
 * its agents are scripted, unless the run started local gateways (`--agents`).
 */
async function services() {
  if (appInfo().packaged || devDataFrom(process.env) !== "fake") {
    return { platform: desktopPlatform(), extensions: desktopExtensions };
  }
  const { withFakeAgents, withFakeServices } = await import("@otter/core/fake");
  const { installFakeAccounting } = await import("@otter/extension-otter-accounting/fake");
  const platform = await withFakeServices(desktopPlatform());
  installFakeAccounting(platform);
  return {
    platform,
    extensions: process.env[DEMO_AGENTS_ENV]
      ? desktopExtensions
      : withFakeAgents(desktopExtensions),
  };
}

async function invoke(core: Core, id: number, channel: string, params: unknown): Promise<void> {
  postToMain({ type: "result", id, ...(await core.call(channel, params)) });
}

const ready = start();
ready.catch(async (err: unknown) => {
  logger.error("backend", "Core failed to start", err);
  const Sentry = await sentryReady.catch(() => null);
  if (Sentry) await Sentry.flush(2_000);
  process.exit(1);
});

process.parentPort.on("message", (event) => {
  const message = event.data as ToBackend;
  if (message.type === "invoke") {
    void ready.then(
      (core) => invoke(core, message.id, message.channel, message.params),
      () => {},
    );
  } else if (message.type === "reply") {
    settleRequest(message.id, message.result, message.error);
  } else if (message.type === "resume") {
    for (const listener of resumeListeners) listener();
  } else if (message.type === "presence") {
    setDesktopPresence(message.active);
  } else if (message.type === "shutdown") {
    void ready
      .then((core) => core.shutdown())
      .then(
        () => {
          closeDesktopDatabase();
          process.exit(0);
        },
        (error: unknown) => {
          logger.error("backend", "Shutdown failed", error);
          process.exit(1);
        },
      );
  }
});

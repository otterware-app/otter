import type { GatewayEvent } from "./rows.ts";
import { createConnection } from "./connection.ts";

import * as Semaphore from "effect/Semaphore";
import {
  agentActivity,
  evaluate,
  logger,
  type AgentContext,
  type AgentType,
  type ChatProvider,
} from "@otter/core/extension-kit";
import * as Effect from "effect/Effect";
import { OPENCLAW_DEFAULTS, type OpenClawSettings } from "./settings.ts";
import type { OpenClawChange, OpenClawModels } from "../shared/setup.ts";

import { createTalks, talkReady } from "./openclaw-talk.ts";
import { agentAvatar, changeOpenClaw, openClawModels } from "./models.ts";
import {
  channelTargets,
  listTasks,
  removeTask,
  runRows,
  runTask,
  saveTask,
  setTaskEnabled,
  taskModels,
  taskRuns,
  type CronGateway,
} from "./schedules.ts";
import {
  type Gateway,
  holdsAll,
  GatewayRefused,
  OTTER_SEND,
  CONNECT_PROBLEMS,
  connectError,
  listAgents,
  whoAmI,
  talkGateway,
  startingAgent,
} from "./gateway.ts";
import { type Turn } from "./run-state.ts";

import { transcript } from "./transcript.ts";

import { createWatcher } from "./watch.ts";
import { turnMethods } from "./turns.ts";
import { createToolHost } from "./tools.ts";
import { sessionMethods } from "./sessions.ts";
import { browserMethods } from "./browser.ts";
export type OpenClawProvider = ChatProvider<OpenClawSettings> & {
  reset(url: string): void;
  allowFullAccess(settings: OpenClawSettings, changed: () => void): Promise<void>;
  allowOwner(settings: OpenClawSettings): Promise<void>;
  /** Null without full access, which changing them needs. */
  models(settings: OpenClawSettings): Promise<OpenClawModels | null>;
  /** Changes the gateway's defaults (agentId null), or one of its agents. */
  change(settings: OpenClawSettings, agentId: string | null, change: OpenClawChange): Promise<void>;
};

/**
 * One OpenClaw gateway you added: this device pairs with it as a device of its own (its own key
 * and token, in the agent's secrets), and its connection, runs, watchers and calls are its own.
 */
export function createOpenClaw(agent: AgentContext): OpenClawProvider {
  const { id } = agent;
  const activity = agentActivity();
  const calls = createTalks(activity);
  const listeners = new Set<(event: GatewayEvent) => void>([
    ({ event, payload }) => calls.onTalkFrame(event, payload),
  ]);
  const closeListeners = new Set<(client: Gateway["client"]) => void>([calls.talksLost]);

  const turns = new Map<string, Turn>();
  const detach = () => {
    for (const [requestId, turn] of turns)
      turn.finish({ requestId, type: "error", message: "detached" });
  };
  const connection = createConnection(agent, activity, {
    listeners,
    closeListeners,
    reset(url) {
      watcher.reset(url);
      tools.close();
      detach();
    },
    ready(g) {
      watcher.connected();
      return tools.lend(g);
    },
  });
  const session = { connection, activity, turns, listeners, closeListeners };
  const watcher = createWatcher(session);

  const { gateway, reset, allowFullAccess, allowOwner, hasCredentials, settingsView } = connection;
  const connect = (settings: OpenClawSettings) =>
    gateway(settings).pipe(
      Effect.mapError(
        (error) => new Error(CONNECT_PROBLEMS[connectError(error)] ?? CONNECT_PROBLEMS.unreachable),
      ),
    );
  const cronGateway = Effect.fnUntraced(function* (
    settings: OpenClawSettings,
  ): Effect.fn.Return<CronGateway, Error> {
    const g = yield* connect(settings);
    return {
      request: (method, params) => g.client.request(method, params),
      scopes: g.scopes,
      otterChannel: g.methods.includes(OTTER_SEND),
    };
  });

  const tools = createToolHost(session, id, cronGateway);
  // One at a time: each patch names the config it read, and the gateway refuses it once another
  // has landed since.
  const configWrite = Semaphore.makeUnsafe(1);

  return {
    reset,
    allowFullAccess: (settings, changed) => Effect.runPromise(allowFullAccess(settings, changed)),
    allowOwner: (settings) => Effect.runPromise(allowOwner(settings)),

    models(settings) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const g = yield* gateway(settings);
          return holdsAll(g.scopes) ? yield* openClawModels(g.client.request) : null;
        }),
      );
    },

    change(settings, agentId, change) {
      return Effect.runPromise(
        configWrite.withPermits(1)(
          gateway(settings).pipe(
            Effect.flatMap((g) => changeOpenClaw(g.client.request, agentId, change)),
          ),
        ),
      );
    },

    settingsView: () => Effect.runPromise(settingsView),
    checkStatus(settings) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const base = {
            version: null,
            models: [],
            model: null,
            sessions: true,
          };
          if (!settings.url || !(yield* hasCredentials)) {
            return {
              ...base,
              installed: false,
              status: "warning" as const,
              auth: { status: "unknown" as const },
              message: "Paste a setup code to connect.",
            };
          }
          let connected = false;
          // A connection this check opens needn't check again.
          connection.checkFailed = false;
          const status = yield* Effect.result(
            Effect.gen(function* () {
              const g = yield* gateway(settings);
              connected = true;
              const [{ defaultId, agents }, me, talk] = yield* Effect.all(
                [listAgents(g), whoAmI(g), talkReady(talkGateway(g))],
                { concurrency: "unbounded" },
              );
              return {
                ...base,
                installed: true,
                status: "ready" as const,
                auth: { status: "authenticated" as const, ...me },
                talk,
                models: agents.map((agent) => ({
                  slug: agent.id,
                  name: agent.identity?.name ?? agent.name ?? agent.id,
                  ...(agent.id === defaultId ? { isDefault: true } : {}),
                  avatar: agentAvatar(agent),
                  emoji: agent.identity?.emoji,
                })),
                message: yield* evaluate(() => new URL(settings.url).host),
              };
            }),
          );
          if (status._tag === "Success") return status.success;
          const error = status.failure;
          connection.checkFailed = true;
          const code = connectError(error);
          logger.info("agent", "openclaw check failed", { code });
          // Connected, but the gateway refused what was asked (restarting, a missing scope).
          if (connected && error instanceof GatewayRefused)
            return {
              ...base,
              installed: true,
              status: "error" as const,
              auth: { status: "authenticated" as const },
              message: `The gateway answered: ${error.message}`,
            };
          return {
            ...base,
            installed: code !== "unreachable",
            status: code === "pairing_required" ? ("warning" as const) : ("error" as const),
            auth: {
              status: code === "unreachable" ? ("unknown" as const) : ("unauthenticated" as const),
            },
            message:
              code === "pairing_required"
                ? "Approve this device on the gateway."
                : code === "origin_not_allowed"
                  ? "The gateway doesn't allow this site yet."
                  : code === "unauthorized"
                    ? "The gateway refused the setup code or token. Make a new setup code."
                    : "Can't reach the gateway.",
          };
        }),
      );
    },

    ...turnMethods(session, calls, tools, watcher),
    ...sessionMethods(gateway),
    ...browserMethods(gateway),
    ...watcher.methods,
    schedules: {
      list(settings) {
        return Effect.runPromise(
          Effect.gen(function* () {
            if (!settings.url || !(yield* hasCredentials)) return null;
            const g = yield* cronGateway(settings);
            const { defaultId } = yield* listAgents(yield* gateway(settings)).pipe(
              Effect.catch(() => Effect.succeed({ defaultId: "main" })),
            );
            return yield* listTasks(g, defaultId);
          }),
        );
      },
      save: (settings, id, input) =>
        Effect.runPromise(
          cronGateway(settings).pipe(Effect.flatMap((g) => saveTask(g, id, input))),
        ),
      setEnabled: (settings, id, enabled) =>
        Effect.runPromise(
          cronGateway(settings).pipe(Effect.flatMap((g) => setTaskEnabled(g, id, enabled))),
        ),
      runNow: (settings, id) =>
        Effect.runPromise(cronGateway(settings).pipe(Effect.flatMap((g) => runTask(g, id)))),
      remove: (settings, id) =>
        Effect.runPromise(cronGateway(settings).pipe(Effect.flatMap((g) => removeTask(g, id)))),
      runs: (settings, id, limit) =>
        Effect.runPromise(
          cronGateway(settings).pipe(Effect.flatMap((g) => taskRuns(g, id, limit))),
        ),
      runTranscript: (settings, id, runId) =>
        Effect.runPromise(
          cronGateway(settings).pipe(
            Effect.flatMap((g) => runRows(g, id, runId)),
            Effect.map((rows) => transcript(rows)),
          ),
        ),
      targets: (settings, agent, channel) =>
        Effect.runPromise(
          cronGateway(settings).pipe(Effect.flatMap((g) => channelTargets(g, agent, channel))),
        ),
      models: (settings, agent) =>
        Effect.runPromise(cronGateway(settings).pipe(Effect.flatMap((g) => taskModels(g, agent)))),
    },

    talk: {
      start(settings, sessionId, emit) {
        return Effect.runPromise(
          Effect.gen(function* () {
            const g = yield* connect(settings);
            const sessionKey =
              sessionId ||
              `agent:${yield* startingAgent(g, settings)}:otter-mail:${crypto.randomUUID()}`;
            return yield* calls.startTalk(talkGateway(g), sessionKey, emit);
          }),
        );
      },
      audio: (id, audio) => Effect.runPromise(calls.talkAudio(id, audio)),
      played: (id, mark) => Effect.runPromise(calls.talkPlayed(id, mark)),
      end: (id) => Effect.runPromise(calls.endTalk(id)),
    },

    shutdown() {
      if (activity.closed) return;
      calls.endAllTalks();
      tools.close();
      watcher.close();
      detach();
      connection.close();
      activity.close();
    },
  };
}
export const openClawAgent = {
  kind: "openclaw",
  displayName: "OpenClaw",
  defaults: OPENCLAW_DEFAULTS,
  fields: {
    enabled: "boolean",
    model: "string",
    disabledAgents: "strings",
    runtimeMode: "runtimeMode",
  },
  secrets: ["token", "bootstrap-token", "device-key", "device-token"],
  restartFields: ["url"],
  deviceSecrets: ["bootstrap-token", "device-key", "device-token"],
  create: createOpenClaw,
} satisfies AgentType<OpenClawSettings>;
export { normalizeOpenClawUrl, parseOpenClawSetupCode } from "./pairing.ts";
export { waitingOnYield, turnRows } from "./run-state.ts";
export { sessionBrowserTargetOf, browserTabOf, nodeBrowserTabOf } from "./browser-target.ts";
export { ownSessionRows, forkEntry } from "./forks.ts";
export { transcript } from "./transcript.ts";
export { lastShownRun, agentRunsSince } from "./deliveries.ts";
export { scheduleText } from "./titles.ts";

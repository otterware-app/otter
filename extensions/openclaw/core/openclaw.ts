import { createConnection } from "./connection.ts";

import * as Semaphore from "effect/Semaphore";
import {
  agentActivity,
  attempt,
  logger,
  type AgentContext,
  type AgentType,
  type ChatProvider,
} from "@otter/core/extension-kit";
import * as Effect from "effect/Effect";
import { OPENCLAW_DEFAULTS, type OpenClawSettings } from "./settings.ts";
import { GatewayProtocolRequestError, type EventFrame } from "@openclaw/gateway-client/browser";
import type { OpenClawChange, OpenClawModels } from "../shared/setup.ts";

import { createTalks, talkReady } from "./openclaw-talk.ts";
import { agentAvatar, changeOpenClaw, openClawModels, type Request } from "./models.ts";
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
  const calls = createTalks();
  const listeners = new Set<(event: EventFrame) => void>([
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
  const tools = createToolHost(session, id, cronGateway);
  const { gateway, reset, allowFullAccess, allowOwner, hasCredentials, settingsView } = connection;
  async function cronGateway(settings: OpenClawSettings): Promise<CronGateway> {
    const g = await gateway(settings).catch((error: unknown) => {
      throw new Error(CONNECT_PROBLEMS[connectError(error)] ?? CONNECT_PROBLEMS.unreachable);
    });
    return {
      request: (method, params) => g.client.request(method, params),
      scopes: g.scopes,
      otterChannel: g.methods.includes(OTTER_SEND),
    };
  }

  const request =
    (g: Gateway): Request =>
    (method, params) =>
      g.client.request(method, params);

  // One at a time: each patch names the config it read, and the gateway refuses it once another
  // has landed since.
  const configWrite = Semaphore.makeUnsafe(1);

  return {
    reset,
    allowFullAccess,
    allowOwner,

    async models(settings) {
      const g = await gateway(settings);
      return holdsAll(g.scopes) ? openClawModels(request(g)) : null;
    },

    change(settings, agentId, change) {
      return Effect.runPromise(
        configWrite.withPermits(1)(
          attempt(async () => changeOpenClaw(request(await gateway(settings)), agentId, change)),
        ),
      );
    },

    settingsView,
    async checkStatus(settings) {
      const base = {
        version: null,
        models: [],
        model: null,
        sessions: true,
      };
      if (!settings.url || !(await hasCredentials())) {
        return {
          ...base,
          installed: false,
          status: "warning",
          auth: { status: "unknown" },
          message: "Paste a setup code to connect.",
        };
      }
      let connected = false;
      // A connection this check opens needn't check again.
      connection.checkFailed = false;
      try {
        const g = await gateway(settings);
        connected = true;
        const [{ defaultId, agents }, me, talk] = await Promise.all([
          listAgents(g),
          whoAmI(g),
          talkReady(talkGateway(g), activity.signal),
        ]);
        return {
          ...base,
          installed: true,
          status: "ready",
          auth: { status: "authenticated", ...me },
          talk,
          models: agents.map((agent) => ({
            slug: agent.id,
            name: agent.identity?.name ?? agent.name ?? agent.id,
            ...(agent.id === defaultId ? { isDefault: true } : {}),
            avatar: agentAvatar(agent),
            emoji: agent.identity?.emoji,
          })),
          message: new URL(settings.url).host,
        };
      } catch (error) {
        connection.checkFailed = true;
        const code = connectError(error);
        logger.info("agent", "openclaw check failed", { code, error: String(error) });
        // Connected, but the gateway refused what was asked (restarting, a missing scope).
        if (connected && error instanceof GatewayProtocolRequestError)
          return {
            ...base,
            installed: true,
            status: "error",
            auth: { status: "authenticated" },
            message: `The gateway answered: ${error.message}`,
          };
        return {
          ...base,
          installed: code !== "unreachable",
          status: code === "pairing_required" ? "warning" : "error",
          auth: { status: code === "unreachable" ? "unknown" : "unauthenticated" },
          message:
            code === "pairing_required"
              ? "Approve this device on the gateway."
              : code === "origin_not_allowed"
                ? "The gateway doesn't allow this site yet."
                : code === "unauthorized"
                  ? "The gateway refused the setup code or token. Make a new setup code."
                  : "Can't reach the gateway.",
        };
      }
    },

    ...turnMethods(session, calls, tools, watcher),
    ...sessionMethods(gateway),
    ...browserMethods(gateway),
    ...watcher.methods,
    schedules: {
      async list(settings) {
        if (!settings.url || !(await hasCredentials())) return null;
        const g = await cronGateway(settings);
        const { defaultId } = await listAgents(await gateway(settings)).catch(() => ({
          defaultId: "main",
        }));
        return listTasks(g, defaultId);
      },
      save: async (settings, id, input) => saveTask(await cronGateway(settings), id, input),
      setEnabled: async (settings, id, enabled) =>
        setTaskEnabled(await cronGateway(settings), id, enabled),
      runNow: async (settings, id) => runTask(await cronGateway(settings), id),
      remove: async (settings, id) => removeTask(await cronGateway(settings), id),
      runs: async (settings, id, limit) => taskRuns(await cronGateway(settings), id, limit),
      runTranscript: async (settings, id, runId) =>
        transcript(await runRows(await cronGateway(settings), id, runId)),
      targets: async (settings, agent, channel) =>
        channelTargets(await cronGateway(settings), agent, channel),
      models: async (settings, agent) => taskModels(await cronGateway(settings), agent),
    },

    talk: {
      async start(settings, sessionId, emit) {
        const g = await gateway(settings).catch((error: unknown) => {
          throw new Error(CONNECT_PROBLEMS[connectError(error)] ?? CONNECT_PROBLEMS.unreachable);
        });
        const sessionKey =
          sessionId ||
          `agent:${await startingAgent(g, settings)}:otter-mail:${crypto.randomUUID()}`;
        return calls.startTalk(talkGateway(g), sessionKey, emit);
      },
      audio: calls.talkAudio,
      played: calls.talkPlayed,
      end: calls.endTalk,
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
export { normalizeOpenClawUrl, type OpenClawSetupCode, parseOpenClawSetupCode } from "./pairing.ts";
export { waitingOnYield, spawnedIn, runChains, turnRows } from "./run-state.ts";
export {
  type SessionBrowserTarget,
  sessionBrowserTargetOf,
  browserTabOf,
  nodeBrowserTabOf,
} from "./browser-target.ts";
export { type SessionForkMetadata, ownSessionRows, forkEntry } from "./forks.ts";
export { transcript, toolOutput } from "./transcript.ts";
export { cursorOf, rowsAfter, lastShownRun, agentRunsSince } from "./deliveries.ts";
export { scheduleText } from "./titles.ts";

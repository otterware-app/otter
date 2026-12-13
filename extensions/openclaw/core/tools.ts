import {
  REMOTE_TOOL_INSTRUCTIONS,
  agentSettings,
  attempt,
  hostsTools,
  platform,
  logger,
  type AgentTool,
  type ToolCaller,
} from "@otter/core/extension-kit";
import { callGatewayTool, gatewayTools } from "./installed-tools.ts";
import * as Effect from "effect/Effect";
import { type OpenClawSettings } from "./settings.ts";
import { GatewayProtocolRequestError } from "@openclaw/gateway-client/browser";
import { type CronGateway, promptedTask, setTaskPrompt } from "./schedules.ts";
import { type Gateway, holdsAll, TOOLS_NEXT, TOOLS_POLL_MS } from "./gateway.ts";
import { ownsRun } from "./run-state.ts";
import { type Session, RECONNECT_DELAYS_MS } from "./session.ts";
export function createToolHost(
  { connection, activity, turns }: Session,
  id: string,
  cronGateway: (settings: OpenClawSettings) => Promise<CronGateway>,
) {
  /** Still this connection: a new one lends the tools itself. */
  async function isCurrent(g: Gateway): Promise<boolean> {
    const now = await connection.current?.ready.catch(() => null);
    return now?.client === g.client;
  }

  /** This device, to the gateway's plugin: which of the user's devices runs a call. */
  const toolDevice = crypto.randomUUID();

  /** Each chat's caller: what it allowed for the chat holds for its next calls. */
  const toolCallers = new Map<string, ToolCaller>();

  /**
   * What the agent's own turn can't change: OpenClaw keeps a scheduled task's prompt to the chat
   * that made it, or to a channel owner it vouches for, and it vouches only for channels it ships
   * or installs from its catalog. This device, the user's, changes it instead, once they allow it
   * in the chat.
   */
  const updateScheduledTask = (sessionKey: string): AgentTool => ({
    name: "update_scheduled_task",
    title: "Change a scheduled task",
    description:
      "Replaces the prompt of one of the gateway's automations (scheduled tasks), as the user, once they allow it. Use it when the cron tool refuses to change an automation's prompt because it has no recorded owner or belongs to another conversation, or can't find it. The cron tool still enables, disables, reschedules, runs and removes them.",
    input: {
      type: "object",
      properties: {
        task: { type: "string", description: "The automation's id, or its name." },
        prompt: {
          type: "string",
          description: "Its whole new prompt, which replaces the one it has.",
        },
      },
      required: ["task", "prompt"],
    },
    run: (args, ctx) =>
      Effect.gen(function* () {
        // From the user's own message in a chat: a scheduled run reading mail mustn't rewrite what
        // runs next, even in a chat that has a turn open.
        const run = toolRuns.get(sessionKey);
        if (![...turns.values()].some((t) => t.sessionKey === sessionKey && ownsRun(t, run)))
          return yield* Effect.fail(
            new Error("Scheduled tasks change only from what you send in an Otter chat."),
          );
        const task = typeof args.task === "string" ? args.task.trim() : "";
        const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
        if (!task || !prompt)
          return yield* Effect.fail(new Error('"task" and "prompt" are required.'));
        const current = yield* attempt(() => agentSettings(id));
        const g = yield* attempt(() => cronGateway(current as OpenClawSettings));
        const found = yield* attempt(() => promptedTask(g, task));
        yield* ctx.confirm(`Change what “${found.name}” asks to:\n\n${prompt}`);
        yield* attempt(() => setTaskPrompt(g, found, prompt));
        return { ok: true, task: found.id, name: found.name };
      }),
  });

  function toolCaller(sessionKey: string): ToolCaller {
    let caller = toolCallers.get(sessionKey);
    if (!caller) {
      caller = {
        // A change asks in the chat first unless the agent has full access, as Claude's and Codex's do.
        mode: async () => ((await agentSettings(id)) as OpenClawSettings).runtimeMode,
        tools: [updateScheduledTask(sessionKey)],
        turn: () => {
          const turn = turnFor(sessionKey, toolRuns.get(sessionKey));
          return turn ? { requestId: turn.requestId, emit: turn.emit } : null;
        },
      };
      toolCallers.set(sessionKey, caller);
    }
    return caller;
  }

  let lifetime = new AbortController();

  function turnFor(sessionKey: string, runId?: string) {
    const here = [...turns.values()].filter((turn) => turn.sessionKey === sessionKey);
    if (runId) return here.find((turn) => ownsRun(turn, runId));
    return here.length === 1 ? here[0] : undefined;
  }

  /** The run each chat's latest call came from: its turn asks for approval and owns its pages. */
  const toolRuns = new Map<string, string | undefined>();

  /** On the connection to that gateway now: a call outlives the one it came on. */
  async function onGateway(g: Gateway): Promise<Gateway> {
    const now =
      connection.current?.url === g.url ? await connection.current.ready.catch(() => null) : null;
    return now ?? g;
  }

  /**
   * Otter's tools (mail, calendars, the browser) for the gateway's agents: this device asks
   * the plugin for calls while it watches the gateway, runs each and answers.
   */
  async function lendTools(g: Gateway): Promise<void> {
    if (!g.methods.includes(TOOLS_NEXT) || !holdsAll(g.scopes)) return;
    if (!hostsTools() && platform().kind === "mobile") return;
    const caller: ToolCaller = {
      mode: () => "approval-required",
      turn: () => null,
      tools: [updateScheduledTask("")],
    };
    while (await isCurrent(g)) {
      let calls: {
        callId: string;
        name: string;
        args: Record<string, unknown>;
        sessionKey: string;
        runId?: string;
      }[];
      try {
        const available = hostsTools();
        ({ calls } = await g.client.request<{ calls: typeof calls }>(
          TOOLS_NEXT,
          {
            device: toolDevice,
            tools: available ? gatewayTools(caller) : [],
            sessions: [...new Set([...turns.values()].map((t) => t.sessionKey))],
            instructions: available ? REMOTE_TOOL_INSTRUCTIONS : undefined,
            waitMs: TOOLS_POLL_MS,
          },
          { timeoutMs: TOOLS_POLL_MS + 15_000 },
        ));
      } catch (error) {
        if (activity.closed) return;
        // A dropped connection ends it (the next one lends them again); anything else, again soon.
        logger.info("agent", "openclaw tools poll failed", { error: String(error) });
        if (!(await activity.wait(RECONNECT_DELAYS_MS[2]))) return;
        continue;
      }
      if (connection.current?.client !== g.client) return;
      for (const call of calls) void runCall(g, call);
    }
  }

  /** Takes a call (another device may have it by now: then it isn't run), runs it and answers. */
  async function runCall(
    g: Gateway,
    call: {
      callId: string;
      name: string;
      args: Record<string, unknown>;
      sessionKey: string;
      runId?: string;
    },
  ): Promise<void> {
    // Over the connection there is now, a few times: a reconnect mustn't lose a change that's done.
    const version = connection.version;
    const expired = () => activity.closed || version !== connection.version;
    const reply = async (params: Record<string, unknown>) => {
      for (let attempt = 0; ; attempt++) {
        try {
          const active = await onGateway(g);
          if (expired()) throw new Error("detached");
          return await active.client.request<{ ok?: boolean }>("otter.tools.result", {
            callId: call.callId,
            device: toolDevice,
            ...params,
          });
        } catch (error) {
          if (expired() || error instanceof GatewayProtocolRequestError || attempt >= 3)
            throw error;
          if (!(await activity.wait(RECONNECT_DELAYS_MS[attempt + 1]))) throw error;
        }
      }
    };
    // A timed-out gateway call can leave a local approval waiting after the agent moved
    // on. Tie it to the originating turn, including the time spent acknowledging pickup.
    const turn = turnFor(call.sessionKey, call.runId);
    const signal = turn
      ? AbortSignal.any([lifetime.signal, turn.toolCalls.signal])
      : lifetime.signal;
    try {
      if (!(await reply({ taken: true })).ok || expired()) return;
      if (signal.aborted || turn !== turnFor(call.sessionKey, call.runId)) {
        await reply({ text: "The turn ended.", isError: true });
        return;
      }
      toolRuns.set(call.sessionKey, call.runId);
      const caller = toolCaller(call.sessionKey);
      await reply(await callGatewayTool(caller, call.name, call.args ?? {}, signal));
    } catch (error) {
      logger.info("agent", "openclaw tool call failed", { tool: call.name, error: String(error) });
    }
  }
  function close() {
    lifetime.abort();
    lifetime = new AbortController();
    toolRuns.clear();
    toolCallers.clear();
  }
  return { device: toolDevice, lend: lendTools, close };
}

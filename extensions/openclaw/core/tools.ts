import * as Predicate from "effect/Predicate";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { readableItems } from "@otter/shared/schema";
import { rowSchema, optionalBoolean, optionalString } from "./rows.ts";

import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";

import * as Deferred from "effect/Deferred";
import * as Schedule from "effect/Schedule";
import {
  REMOTE_TOOL_INSTRUCTIONS,
  agentSettings,
  hostsTools,
  platform,
  logger,
  type AgentTool,
  type ToolCaller,
} from "@otter/core/extension-kit";
import { callGatewayTool, gatewayTools } from "./installed-tools.ts";
import * as Effect from "effect/Effect";
import { OPENCLAW_DEFAULTS, type OpenClawSettings } from "./settings.ts";

import { type CronGateway, promptedTask, setTaskPrompt } from "./schedules.ts";
import { type Gateway, read, holdsAll, TOOLS_NEXT, TOOLS_POLL_MS } from "./gateway.ts";
import { ownsRun } from "./run-state.ts";
import { type Session, RECONNECT_DELAYS_MS, reconnectSchedule } from "./session.ts";
const toolCall = S.Struct({
  callId: S.String,
  name: S.String,
  args: rowSchema.pipe(
    S.catchDecoding(() => Effect.succeed(Option.some({}))),
    S.withDecodingDefaultType(Effect.sync(() => ({}))),
  ),
  sessionKey: S.String,
  runId: optionalString,
});

const readCalls = read(S.Struct({ calls: readableItems(toolCall) }));

const readCompletion = read(S.Struct({ ok: optionalBoolean }));

export function createToolHost(
  { connection, activity, turns }: Session,
  id: string,
  cronGateway: (settings: OpenClawSettings) => Effect.Effect<CronGateway, Error>,
) {
  /** This device, to the gateway's plugin: which of the user's devices runs a call. */
  const toolDevice = crypto.randomUUID();
  const settings = agentSettings(id).pipe(
    Effect.map((value) => ({
      ...OPENCLAW_DEFAULTS,
      ...value,
      runtimeMode: value.runtimeMode ?? OPENCLAW_DEFAULTS.runtimeMode,
    })),
  );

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
        const g = yield* cronGateway(yield* settings);
        const found = yield* promptedTask(g, task);
        yield* ctx.confirm(`Change what “${found.name}” asks to:\n\n${prompt}`);
        yield* setTaskPrompt(g, found, prompt);
        return { ok: true, task: found.id, name: found.name };
      }),
  });

  function toolCaller(sessionKey: string): ToolCaller {
    let caller = toolCallers.get(sessionKey);
    if (!caller) {
      caller = {
        // A change asks in the chat first unless the agent has full access, as Claude's and Codex's do.
        mode: () => Effect.map(settings, (value) => value.runtimeMode),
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

  let lifetime = Deferred.makeUnsafe<void>();

  function turnFor(sessionKey: string, runId?: string) {
    const here = [...turns.values()].filter((turn) => turn.sessionKey === sessionKey);
    if (runId) return here.find((turn) => ownsRun(turn, runId));
    return here.length === 1 ? here[0] : undefined;
  }

  /** The run each chat's latest call came from: its turn asks for approval and owns its pages. */
  const toolRuns = new Map<string, string | undefined>();

  /** On the connection to that gateway now: a call outlives the one it came on. */
  const onGateway = (g: Gateway) =>
    connection.current?.url === g.url
      ? connection.current.ready.pipe(Effect.catch(() => Effect.succeed(g)))
      : Effect.succeed(g);

  /**
   * Otter's tools (mail, calendars, the browser) for the gateway's agents: this device asks
   * the plugin for calls while it watches the gateway, runs each and answers.
   */
  const lendTools = Effect.fnUntraced(function* (g: Gateway) {
    if (!g.methods.includes(TOOLS_NEXT) || !holdsAll(g.scopes)) return;
    if (!(yield* hostsTools) && platform().kind === "mobile") return;
    const caller: ToolCaller = {
      mode: () => "approval-required",
      turn: () => null,
      tools: [updateScheduledTask("")],
    };
    const poll = Effect.gen(function* () {
      if (connection.current?.client !== g.client) return false;
      const available = yield* hostsTools;
      const tools = available ? yield* gatewayTools(caller) : [];
      const { calls } = yield* g.client
        .request(
          TOOLS_NEXT,
          {
            device: toolDevice,
            tools,
            sessions: [...new Set([...turns.values()].map((t) => t.sessionKey))],
            instructions: available ? REMOTE_TOOL_INSTRUCTIONS : undefined,
            waitMs: TOOLS_POLL_MS,
          },
          { timeoutMs: TOOLS_POLL_MS + 15_000 },
        )
        .pipe(readCalls);
      if (connection.current?.client !== g.client) return false;
      for (const call of calls) activity.run(runCall(g, call));
      return true;
    });
    yield* poll.pipe(
      Effect.retry({
        schedule: Schedule.spaced(RECONNECT_DELAYS_MS[2]),
        while: () => connection.current?.client === g.client,
      }),
      Effect.repeat({ while: (again) => again }),
      Effect.ignore,
    );
  });

  const runCall = Effect.fnUntraced(function* (g: Gateway, call: typeof toolCall.Type) {
    // Over the connection there is now, a few times: a reconnect mustn't lose a change that's done.
    const version = connection.version;
    const expired = () => activity.closed || version !== connection.version;
    const reply = (params: Record<string, unknown>) =>
      Effect.gen(function* () {
        const active = yield* onGateway(g);
        if (expired()) return yield* Effect.fail(new Error("detached"));
        return yield* active.client
          .request("otter.tools.result", { callId: call.callId, device: toolDevice, ...params })
          .pipe(readCompletion);
      }).pipe(
        Effect.retry({
          schedule: reconnectSchedule(1),
          times: 3,
          while: (error) => !expired() && !Predicate.isTagged(error, "GatewayRefused"),
        }),
      );
    // A timed-out gateway call can leave a local approval waiting after the agent moved
    // on. Tie it to the originating turn, including the time spent acknowledging pickup.
    const turn = turnFor(call.sessionKey, call.runId);
    const ended = lifetime;
    const picked = yield* Effect.result(reply({ taken: true }));
    if (picked._tag === "Failure" || !picked.success.ok || expired()) return;
    if (
      (turn && Deferred.isDoneUnsafe(turn.toolCalls)) ||
      turn !== turnFor(call.sessionKey, call.runId)
    ) {
      yield* reply({ text: "The turn ended.", isError: true }).pipe(Effect.ignore);
      return;
    }
    toolRuns.set(call.sessionKey, call.runId);
    const caller = toolCaller(call.sessionKey);
    const stop = turn
      ? Effect.raceFirst(Deferred.await(ended), Deferred.await(turn.toolCalls))
      : Deferred.await(ended);
    const run = Effect.scoped(
      Effect.gen(function* () {
        const scope = yield* Scope.fork(yield* Effect.scope);
        const signal = yield* Scope.provide(Effect.abortSignal, scope);
        const release = Scope.close(scope, Exit.void);
        yield* Effect.forkChild(Effect.andThen(stop, release), { startImmediately: true });
        return yield* callGatewayTool(caller, call.name, call.args, signal);
      }),
    );
    yield* run.pipe(
      Effect.flatMap(reply),
      Effect.catch(() => Effect.sync(() => logger.info("agent", "openclaw tool call failed"))),
    );
  });
  function close() {
    Deferred.doneUnsafe(lifetime, Effect.void);
    lifetime = Deferred.makeUnsafe<void>();
    toolRuns.clear();
    toolCallers.clear();
  }
  return { device: toolDevice, lend: lendTools, close };
}

import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import {
  logger,
  openClawStep,
  readAttachment,
  toBase64,
  type ApprovalRequest,
  type ChatQuestion,
} from "@otter/core/extension-kit";
import { OPENCLAW_DEFAULTS, type OpenClawSettings } from "./settings.ts";
import { GatewayProtocolRequestError, type EventFrame } from "@openclaw/gateway-client/browser";
import { OpenClawText } from "./openclaw-stream.ts";
import { type Gateway, connectError, startingAgent, sendAsOwner } from "./gateway.ts";
import {
  type Turn,
  CHOICES,
  sessionName,
  ownsRun,
  descends,
  type RunState,
  runState,
  waitOn,
  catchUp,
  spawnedBy,
  AGENT_RUN,
  newTurn,
  DECISIONS,
} from "./run-state.ts";
import { remember } from "./deliveries.ts";
import { UNSHOWN_TOOLS, toolOutput, COMPACTION, compactionId, isCompaction } from "./transcript.ts";
import { nameSession } from "./titles.ts";
import { type Session, type Methods, RECONNECT_DELAYS_MS } from "./session.ts";
import type { createToolHost } from "./tools.ts";
import type { createTalks } from "./openclaw-talk.ts";
import type { createWatcher } from "./watch.ts";
/** The gateway closes every chat on the connection when a frame is over 25 MB. */
const MAX_MESSAGE_BYTES = 24 * 1024 * 1024;
const QUIET_MS = 60_000;
/**
 * The gateway has no sign-in for its model's provider (OpenClaw's own wording, with no
 * `errorKind`): set up on the gateway, not a failure here.
 */
const UNSET_PROVIDER = /^Auth profile ".*" is not configured for \S+\.$/;
export function turnMethods(
  { connection, activity, turns, listeners, closeListeners }: Session,
  calls: ReturnType<typeof createTalks>,
  tools: ReturnType<typeof createToolHost>,
  { sent, announced, going, continuing }: ReturnType<typeof createWatcher>,
): Methods<"sendTurn" | "resume" | "cancel" | "steer" | "respondApproval" | "answerQuestion"> {
  const { gateway } = connection;

  const approvals = new Map<
    string,
    { requestId: string; approval: ApprovalRequest; kind?: string }
  >();

  const questions = new Map<string, { requestId: string; question: ChatQuestion }>();

  function askApproval(turn: Turn, payload: Record<string, unknown>): void {
    const request = (payload.request ?? {}) as Record<string, unknown>;
    if (request.sessionKey !== turn.sessionKey || typeof payload.id !== "string") return;
    const approval: ApprovalRequest = {
      id: payload.id,
      kind: "command",
      title: "Command approval",
      detail: String(request.command ?? request.commandPreview ?? "") || undefined,
      choices: ["once", "always", "deny"],
    };
    approvals.set(approval.id, { requestId: turn.requestId, approval });
    turn.emit({ requestId: turn.requestId, type: "approval", approval });
  }

  async function askSessionApproval(
    turn: Turn,
    snapshot: Record<string, unknown>,
    source: unknown,
  ): Promise<void> {
    const id = snapshot.id;
    const p = (snapshot.presentation ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || snapshot.status !== "pending" || approvals.has(id)) return;
    if (p.kind !== "exec" && p.kind !== "plugin" && p.kind !== "system-agent") return;
    if (typeof source === "string" && source !== turn.sessionKey) {
      turn.descendants.set(source, Promise.resolve(true));
    }
    const choices = ((p.allowedDecisions ?? []) as string[]).flatMap((d) => CHOICES[d] ?? []);
    const approval: ApprovalRequest =
      p.kind === "exec"
        ? {
            id,
            kind: "command",
            title: "Command approval",
            detail: String(p.commandText ?? "") || undefined,
            choices,
          }
        : {
            id,
            kind: "tool",
            // A change the agent asked OpenClaw to make to itself: its config, plugins, the gateway.
            title:
              p.kind === "system-agent"
                ? "Make a change to OpenClaw"
                : String(p.title ?? "") || "Tool approval",
            detail: String(p.description ?? "") || undefined,
            choices,
          };
    approvals.set(id, { requestId: turn.requestId, approval, kind: p.kind });
    if (typeof source === "string" && source !== turn.sessionKey)
      approval.reason = `Asked by ${await sessionName(turn, source)}`;
    if (approvals.get(id)?.approval !== approval) return;
    turn.emit({ requestId: turn.requestId, type: "approval", approval });
  }

  function approvalResolved(turn: Turn, id: unknown): void {
    if (typeof id === "string" && approvals.delete(id))
      turn.emit({ requestId: turn.requestId, type: "approvalResolved", approvalId: id });
  }

  async function askQuestion(turn: Turn, record: Record<string, unknown>): Promise<void> {
    if (typeof record.id !== "string" || typeof record.sessionKey !== "string") return;
    if (record.status !== "pending") return;
    if (record.sessionKey === turn.sessionKey) {
      if (record.runId && !ownsRun(turn, record.runId)) return;
    } else if (!(await descends(turn, record.sessionKey))) return;
    if (questions.has(record.id)) return;
    const question: ChatQuestion = {
      id: record.id,
      questions: ((record.questions ?? []) as Record<string, unknown>[]).map((q) => ({
        id: String(q.questionId),
        header: String(q.header ?? ""),
        question: String(q.question ?? ""),
        options: ((q.options ?? []) as { label: string; description?: string }[]).map((o) => ({
          label: o.label,
          ...(o.description ? { description: o.description } : {}),
        })),
        multiSelect: q.multiSelect === true,
        secret: q.isSecret === true,
      })),
      expiresAt: Number(record.expiresAtMs) || 0,
    };
    questions.set(question.id, { requestId: turn.requestId, question });
    turn.emit({ requestId: turn.requestId, type: "question", question });
  }

  // Gateways before 2026.7 refuse `includeApprovals`; their exec approvals are listed instead.
  async function watch(turn: Turn): Promise<void> {
    const { client } = turn.gateway;
    const key = turn.sessionKey;
    const subscribed = await client
      .request<{ approvalReplay?: { approvals?: Record<string, unknown>[] } }>(
        "sessions.messages.subscribe",
        { key, includeApprovals: true },
      )
      .catch(() => null);
    turn.sessionApprovals = subscribed !== null;
    if (!subscribed)
      void client
        .request("sessions.messages.subscribe", { key })
        .catch((error: unknown) =>
          logger.info("agent", "openclaw transcript watch failed", { error: String(error) }),
        );
    const [pendingApprovals, pendingQuestions] = await Promise.all([
      subscribed
        ? (subscribed.approvalReplay?.approvals ?? [])
        : client.request<Record<string, unknown>[]>("exec.approval.list", {}).catch(() => []),
      // Needs `operator.questions`, which a device paired before may not have yet.
      client
        .request<{ questions?: Record<string, unknown>[] }>("question.list", {})
        .catch(() => ({ questions: [] })),
    ]);
    await Promise.all([
      ...pendingApprovals.map((payload) =>
        subscribed
          ? askSessionApproval(turn, payload, payload.sourceSessionKey)
          : approvals.has(String(payload.id))
            ? undefined
            : askApproval(turn, payload),
      ),
      ...(pendingQuestions.questions ?? []).map((record) => askQuestion(turn, record)),
    ]);
  }

  /**
   * Follows a run until it ends. The gateway sends every connection its
   * sessions' events, so when the socket drops the run is picked up again on
   * the next one, and what went unseen is read from the transcript. A run
   * that goes quiet (a long command) is asked after, not given up on.
   */
  async function follow(
    turn: Turn,
    settings: OpenClawSettings,
    start: (going: () => boolean) => Promise<void>,
  ): Promise<void> {
    const { requestId, sessionKey, emit } = turn;
    const finished = Deferred.makeUnsafe<void>();
    const active = () => !Deferred.isDoneUnsafe(finished);
    turn.finish = (event) => {
      if (!Deferred.doneUnsafe(finished, Effect.void)) return;
      turn.toolCalls.abort();
      emit(event);
    };
    turns.set(requestId, turn);

    const open = new Set<string>();
    /** Steps whose result came without the output: the transcript has it. */
    const bare = new Set<string>();
    // What went unseen (a dropped socket), never ended (a step whose result
    // didn't come) or came bare is read from the transcript before the turn ends.
    const settle = async (state?: RunState) => {
      turn.ending = true;
      if (turn.resynced || open.size > 0 || bare.size > 0) {
        try {
          state ??= await runState(turn);
          // Its message scrolled out of the history read: what streamed stays.
          if (active() && state.found)
            emit({ requestId, type: "transcript", messages: state.messages });
        } catch (error) {
          logger.info("agent", "openclaw transcript unavailable", { error: String(error) });
        }
      }
      turn.finish({ requestId, type: "done", responseId: null });
    };

    const adopt = (runId: string) => {
      // A message sent meanwhile (from any device) starts a run of its own.
      if (ownsRun(turn, runId) || sent.has(runId)) return;
      logger.info("agent", "openclaw run continues the turn", { requestId, runId });
      // The runs before it yielded: they're over.
      for (const id of [turn.runId, ...turn.steers]) turn.finals.add(id);
      turn.steers.add(runId);
      remember(announced, runId);
      waitOn(turn, false);
      turn.spawned = [];
      turn.text.nextRun();
    };

    let quiet: Fiber.Fiber<void> | undefined;
    const hush = () => {
      quiet?.interruptUnsafe();
      quiet = activity.after(QUIET_MS, () => void check());
    };
    const check = async () => {
      try {
        const state = await runState(turn);
        if (!active()) return;
        waitOn(turn, state.waiting, state.spawned);
        for (const id of state.active) adopt(id);
        if (state.active.length > 0 || turn.yielded) hush();
        else {
          turn.resynced = true;
          await settle(state);
        }
      } catch {
        hush();
      }
    };

    let reconnecting = false;
    const reconnect = async () => {
      if (reconnecting) return;
      reconnecting = true;
      quiet?.interruptUnsafe();
      try {
        await pickUp();
      } finally {
        reconnecting = false;
      }
    };
    // Until the gateway is back, however long that takes (a sleep, a slow restart).
    const pickUp = async () => {
      for (let attempt = 0; ; attempt++) {
        if (
          !(await activity.wait(
            RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)],
          ))
        )
          return;
        if (!active()) return;
        try {
          turn.gateway = await gateway(settings);
          turn.text = new OpenClawText(requestId, emit);
          const state = await runState(turn);
          if (!active()) return;
          logger.info("agent", "openclaw run picked up again", {
            requestId,
            active: state.active.length,
            waiting: state.waiting,
          });
          turn.resynced = true;
          waitOn(turn, state.waiting, state.spawned);
          for (const id of state.active) adopt(id);
          if (state.active.length === 0 && !turn.yielded) return await settle(state);
          catchUp(turn, state);
          await watch(turn);
          if (lost === turn.gateway.client) continue;
          return hush();
        } catch (error) {
          if (error instanceof Error && error.message === "not_configured")
            return turn.finish({ requestId, type: "error", message: "detached" });
          logger.info("agent", "openclaw reconnect failed", { requestId, error: String(error) });
        }
      }
    };

    const seen = new Set<string>();
    const unshown = new Set<string>();
    const startStep = (id: string | undefined, name: string, args: unknown) => {
      if (id?.startsWith("tool_call:")) return;
      if (id && seen.has(`${id}:start`)) return;
      if (id) seen.add(`${id}:start`);
      if (UNSHOWN_TOOLS.has(name)) {
        if (id) unshown.add(id);
        return;
      }
      if (id) open.add(id);
      turn.spawned.push(...spawnedBy(name, args));
      turn.text.boundary();
      emit({ requestId, type: "tool", id, step: openClawStep(name, args) });
    };
    /** The first end that has the output wins; one without it ("item" ends) only closes the step. */
    const endStep = (id: string | undefined, failed: boolean, result?: unknown) => {
      if (id?.startsWith("tool_call:") || (id && unshown.has(id))) return;
      const output = toolOutput(result);
      const reported = result !== undefined;
      if (id && (seen.has(`${id}:output`) || (seen.has(`${id}:done`) && !output))) return;
      if (id) {
        seen.add(`${id}:done`);
        if (output) seen.add(`${id}:output`);
        open.delete(id);
        if (reported) bare.delete(id);
        else if (!output) bare.add(id);
      }
      emit({
        requestId,
        type: "toolResult",
        id,
        output: output || (failed ? "(failed)" : "(done)"),
      });
    };
    /** The session's id: a compaction that runs on its own reports as `<session id>:native-compact`, without the key. */
    let sessionUuid: string | undefined;
    const compacting = (id: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      emit({ requestId, type: "tool", id, step: COMPACTION });
    };
    const compacted = (id: string, output = "") => {
      compacting(id);
      emit({ requestId, type: "toolResult", id, output });
    };
    const compaction = (p: Record<string, unknown>) => {
      const run = String(p.runId ?? "");
      const ours =
        p.sessionKey === undefined
          ? sessionUuid !== undefined && run.startsWith(`${sessionUuid}:`)
          : p.sessionKey === sessionKey;
      if (!ours) return;
      hush();
      const data = (p.data ?? {}) as Record<string, unknown>;
      const id = compactionId(data.itemId ?? run);
      if (data.phase === "start") compacting(id);
      else if (data.phase === "end" && (data.completed === true || data.willRetry !== true))
        compacted(id, data.completed === true ? "" : "Context compaction failed");
    };
    const onEvent = ({ event, payload }: EventFrame) => {
      const p = (payload ?? {}) as Record<string, unknown>;
      // `otter.compaction`: what the Otter plugin reports of a compaction before a run.
      if (event === "agent" && (p.stream === "compaction" || p.stream === "otter.compaction"))
        return compaction(p);
      if (event === "session.approval") {
        if (p.sessionKey !== sessionKey) return;
        const snapshot = (p.approval ?? {}) as Record<string, unknown>;
        if (p.phase === "pending") void askSessionApproval(turn, snapshot, p.sourceSessionKey);
        else approvalResolved(turn, snapshot.id);
        return;
      }
      if (event === "exec.approval.requested") {
        if (!turn.sessionApprovals) askApproval(turn, p);
        return;
      }
      if (event === "exec.approval.resolved") return approvalResolved(turn, p.id);
      if (event === "question.requested") return void askQuestion(turn, p);
      if (event === "question.resolved") {
        if (typeof p.id === "string" && questions.delete(p.id))
          emit({ requestId, type: "questionResolved", questionId: p.id });
        return;
      }
      if (p.sessionKey !== sessionKey) return;
      if (typeof p.sessionId === "string") sessionUuid = p.sessionId;
      if (event === "session.message") {
        const row = (p.message ?? {}) as Record<string, unknown>;
        const meta = (row.__openclaw ?? {}) as {
          runId?: string;
          mirrorOrigin?: unknown;
          toolOutput?: { source?: string };
          itemId?: unknown;
          id?: unknown;
        };
        // A compaction before the run starts sends no events of its own, only this row.
        if (isCompaction(row)) return compacted(compactionId(meta.itemId ?? meta.id));
        if (!turn.resynced) return;
        if ((meta.runId && !ownsRun(turn, meta.runId)) || meta.mirrorOrigin) return;
        if (meta.toolOutput?.source === "provider-response") return;
        hush();
        if (row.role === "assistant" && Array.isArray(row.content))
          for (const part of row.content as Record<string, unknown>[]) {
            if (part.type === "toolCall")
              startStep(
                typeof part.id === "string" ? part.id : undefined,
                String(part.name ?? "tool"),
                part.arguments,
              );
          }
        if (row.role === "toolResult")
          endStep(
            typeof row.toolCallId === "string" ? row.toolCallId : undefined,
            row.isError === true,
            row,
          );
        return;
      }
      // A steer's run may end before its id is back from `chat.send`.
      if (event === "chat" && p.state === "final" && typeof p.runId === "string")
        turn.finals.add(p.runId);
      if (
        turn.yielded &&
        event === "agent" &&
        p.stream === "lifecycle" &&
        (p.data as { phase?: unknown } | undefined)?.phase === "start" &&
        typeof p.runId === "string"
      )
        adopt(p.runId);
      if (p.runId && !ownsRun(turn, p.runId)) return;
      hush();
      if (event === "agent" && p.stream === "assistant") {
        turn.text.assistant((p.data ?? {}) as Record<string, unknown>);
        return;
      }
      if (event === "agent" && p.stream === "item") {
        const data = (p.data ?? {}) as Record<string, unknown>;
        if (data.kind === "preamble" && typeof data.progressText === "string")
          turn.text.preamble(
            typeof data.itemId === "string" ? data.itemId : undefined,
            data.progressText,
            data.phase === "end",
          );
        else if (
          data.kind === "tool" &&
          data.phase === "end" &&
          typeof data.toolCallId === "string"
        )
          endStep(data.toolCallId, data.status === "failed");
        return;
      }
      if (event === "agent" && p.stream === "tool") {
        const data = (p.data ?? {}) as Record<string, unknown>;
        const id = typeof data.toolCallId === "string" ? data.toolCallId : undefined;
        if (data.phase === "start") startStep(id, String(data.name ?? "tool"), data.args);
        else if (data.phase === "result") endStep(id, data.isError === true, data.result);
        return;
      }
      if (event !== "chat") return;
      switch (p.state) {
        case "delta":
          turn.text.chat(p);
          break;
        case "final":
          turn.text.chat(p, true);
          quiet?.interruptUnsafe();
          if (p.yielded === true) {
            waitOn(turn, true);
            hush();
          } else if ([turn.runId, ...turn.steers].every((id) => turn.finals.has(id))) void settle();
          else void check();
          break;
        case "aborted":
          turn.finish({ requestId, type: "error", message: "cancelled" });
          break;
        case "error": {
          const reason = String(p.errorMessage ?? "The run failed.");
          turn.finish({
            requestId,
            type: "error",
            message: `${UNSET_PROVIDER.test(reason) ? "refused" : "agent_error"}: ${reason}`,
          });
          break;
        }
      }
    };
    // Until it has started, `start` deals with a dropped socket itself (a send it may have to repeat).
    let started = false;
    /** The last connection that closed: one that closes while subscribing is picked up after. */
    let lost: Gateway["client"] | null = null;
    const onClose = (client: Gateway["client"]) => {
      lost = client;
      if (started && client === turn.gateway.client) void reconnect();
    };
    listeners.add(onEvent);
    closeListeners.add(onClose);
    try {
      hush();
      await start(active);
      started = true;
      if (lost === turn.gateway.client) void reconnect();
      await Effect.runPromise(Deferred.await(finished));
    } catch (error) {
      logger.info("agent", "openclaw turn failed", { requestId, error: String(error) });
      turn.finish({
        requestId,
        type: "error",
        message: `agent_error: ${error instanceof Error ? error.message : String(error)}`,
      });
    } finally {
      quiet?.interruptUnsafe();
      listeners.delete(onEvent);
      closeListeners.delete(onClose);
      if (turns.get(requestId) === turn) turns.delete(requestId);
      for (const [approvalId, owner] of approvals) {
        if (owner.requestId !== requestId) continue;
        approvals.delete(approvalId);
        emit({ requestId, type: "approvalResolved", approvalId });
      }
      for (const [questionId, owner] of questions) {
        if (owner.requestId !== requestId) continue;
        questions.delete(questionId);
        emit({ requestId, type: "questionResolved", questionId });
      }
      void turn.gateway.client
        .request("sessions.messages.unsubscribe", { key: sessionKey })
        .catch(() => {});
    }
  }
  return {
    async sendTurn(input, settings, emit) {
      const { requestId } = input;
      let g: Gateway;
      try {
        g = await gateway(settings);
      } catch (error) {
        return emit({ requestId, type: "error", message: connectError(error) });
      }

      let sessionKey = input.sessionId;
      if (!sessionKey) {
        sessionKey = `agent:${await startingAgent(g, settings)}:otter-mail:${crypto.randomUUID()}`;
        emit({ requestId, type: "session", sessionId: sessionKey });
        void nameSession(g, sessionKey, input.input, (title) =>
          emit({ requestId, type: "title", title }),
        );
      }

      const attachments = await Promise.all(
        (input.attachments ?? []).map(async (a) => ({
          type: a.kind,
          mimeType: a.mime,
          fileName: a.name,
          content: toBase64(await readAttachment(a)),
        })),
      );

      const turn = newTurn(requestId, sessionKey, g, emit);
      const send = {
        sessionKey,
        message: input.input,
        idempotencyKey: requestId,
        ...(attachments.length > 0 ? { attachments } : {}),
      };
      // The gateway closes the connection on a bigger message, and every chat on it with it.
      if (JSON.stringify(send).length > MAX_MESSAGE_BYTES)
        return emit({
          requestId,
          type: "error",
          message: "refused: Those files are too large for OpenClaw: about 18 MB per message.",
        });
      await follow(turn, settings, async (going) => {
        let sent: { runId?: string } | undefined;
        try {
          sent = await sendAsOwner(g, send, tools.device);
        } catch (error) {
          if (error instanceof GatewayProtocolRequestError) throw error;
          // The socket went before the gateway answered, which may have the message already.
          logger.info("agent", "openclaw send lost its connection", { requestId });
          for (let attempt = 0; !sent; attempt++) {
            if (
              !(await activity.wait(
                RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)],
              ))
            )
              return;
            if (!going()) return;
            try {
              turn.gateway = await gateway(settings);
              const { found } = await runState(turn);
              if (!going()) return;
              sent = found ? {} : await sendAsOwner(turn.gateway, send, tools.device);
            } catch (retry) {
              if (retry instanceof GatewayProtocolRequestError) throw retry;
              if (retry instanceof Error && retry.message === "not_configured") throw retry;
              logger.info("agent", "openclaw send retry failed", {
                requestId,
                error: String(retry),
              });
            }
          }
        }
        turn.runId = sent.runId ?? requestId;
        await watch(turn);
      });
    },

    /**
     * A run the panel lost track of (the app quit, the window closed): still
     * followed here → the panel gets the run so far; else it's found on the
     * gateway by its send, shown as far as it got, and followed if it's going.
     */
    async resume({ requestId, sessionId }, settings, emit) {
      const following = turns.get(requestId);
      if (following) {
        try {
          catchUp(following, await runState(following));
        } catch (error) {
          logger.info("agent", "openclaw transcript unavailable", { error: String(error) });
        }
        for (const { requestId: owner, approval } of approvals.values())
          if (owner === requestId) emit({ requestId, type: "approval", approval });
        for (const { requestId: owner, question } of questions.values())
          if (owner === requestId) emit({ requestId, type: "question", question });
        return;
      }
      let turn: Turn;
      let state: RunState;
      try {
        turn = newTurn(requestId, sessionId, await gateway(settings), emit);
        state = await runState(turn);
      } catch (error) {
        logger.info("agent", "openclaw resume failed", { requestId, error: String(error) });
        return emit({ requestId, type: "error", message: "detached" });
      }
      logger.info("agent", "openclaw resume", {
        requestId,
        found: state.found,
        active: state.active.length,
        waiting: state.waiting,
      });
      const agentRun = requestId.startsWith(AGENT_RUN);
      if (agentRun && going.has(turn.runId) && !state.active.includes(turn.runId))
        state.active.push(turn.runId);
      // A run may not have written anything yet: one the agent started, or a message
      // still queued (behind another run, a compaction), which the gateway lists as active.
      if (!state.found && !state.active.includes(turn.runId))
        return emit(
          agentRun
            ? { requestId, type: "done", responseId: null }
            : { requestId, type: "error", message: "not_received" },
        );
      catchUp(turn, state);
      waitOn(turn, state.waiting, state.spawned);
      for (const id of state.active)
        if (id !== turn.runId) {
          turn.steers.add(id);
          remember(announced, id);
        }
      if (!state.active.includes(turn.runId)) turn.finals.add(turn.runId);
      if (state.active.length === 0 && !state.waiting)
        return emit({ requestId, type: "done", responseId: null });
      await follow(turn, settings, () => watch(turn));
    },

    cancel(requestId) {
      const turn = turns.get(requestId);
      if (!turn) return;
      turn.toolCalls.abort();
      // Waiting on a yield, no run is going to report it stopped, or continue it.
      const waiting = turn.yielded;
      if (waiting) continuing.delete(turn.sessionKey);
      const abort = (client: Gateway["client"]) =>
        client.request("chat.abort", {
          sessionKey: turn.sessionKey,
          ...(turn.steers.size > 0 || waiting ? {} : { runId: turn.runId }),
        });
      const stopped = () => turn.finish({ requestId, type: "error", message: "cancelled" });
      const { url } = turn.gateway;
      const reset = connection.version;
      void abort(turn.gateway.client).then(
        () => waiting && stopped(),
        async (error: unknown) => {
          stopped();
          if (error instanceof GatewayProtocolRequestError) return;
          // On a connection that just dropped, the run goes on: ask again once the gateway is back.
          for (let attempt = 0; attempt < 120; attempt++) {
            if (
              !(await activity.wait(
                RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)],
              ))
            )
              return;
            if (reset !== connection.version) return;
            try {
              const g = await gateway({ ...OPENCLAW_DEFAULTS, url });
              if (reset !== connection.version) return;
              return void (await abort(g.client));
            } catch (retry) {
              if (retry instanceof GatewayProtocolRequestError) return;
              if (retry instanceof Error && retry.message === "not_configured") return;
            }
          }
        },
      );
    },

    async steer(requestId, input) {
      const turn = turns.get(requestId);
      if (!turn) return false;
      // What a call asked of the agent takes nothing once the call is over: the message waits for it.
      if (calls.isCallWork(turn.runId)) return false;
      // A message sent after a hand-off starts a turn of its own; the
      // continuation, when it comes, is a run the agent started.
      if (turn.yielded) {
        continuing.delete(turn.sessionKey);
        turn.finish({ requestId, type: "done", responseId: null });
        return false;
      }
      // The gateway runs a send under its key: the turn owns it before its message
      // row can arrive, which would otherwise read as one sent from elsewhere.
      const key = crypto.randomUUID();
      turn.steers.add(key);
      try {
        const sent = await sendAsOwner(
          turn.gateway,
          { sessionKey: turn.sessionKey, message: input, idempotencyKey: key, queueMode: "steer" },
          tools.device,
        );
        if (sent.runId) turn.steers.add(sent.runId);
        return true;
      } catch {
        turn.steers.delete(key);
        return false;
      }
    },

    async respondApproval(requestId, approvalId, decision) {
      const turn = turns.get(requestId);
      const owner = approvals.get(approvalId);
      if (!turn || owner?.requestId !== requestId) return;
      await turn.gateway.client.request(owner.kind ? "approval.resolve" : "exec.approval.resolve", {
        id: approvalId,
        decision: DECISIONS[decision],
        ...(owner.kind ? { kind: owner.kind } : {}),
      });
      approvals.delete(approvalId);
      turn.emit({ requestId, type: "approvalResolved", approvalId });
    },

    async answerQuestion(requestId, questionId, answers) {
      const turn = turns.get(requestId);
      if (!turn || questions.get(questionId)?.requestId !== requestId) return;
      await turn.gateway.client.request(
        "question.resolve",
        answers ? { id: questionId, answers: { answers } } : { id: questionId, cancel: true },
      );
      questions.delete(questionId);
      turn.emit({ requestId, type: "questionResolved", questionId });
    },
  };
}

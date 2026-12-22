import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { randomUUID } from "node:crypto";
import type {
  CanUseTool,
  EffortLevel,
  Options as ClaudeOptions,
  PermissionResult,
} from "@anthropic-ai/claude-agent-sdk";
import {
  AGENT_INSTRUCTIONS,
  MCP_SERVER_NAME,
  agentWorkspace,
  attachmentsDir,
  ensureShellPath,
  logger,
  toolAccess,
} from "@otter/otter-desktop/extension-kit";
import { attempt, evaluate, type AgentActivity } from "@otter/core/extension-kit";
import type { ApprovalDecision, ApprovalRequest } from "@otter/core/extension-kit";
import { type ClaudeSettings } from "./settings.ts";
import { type Sessions, type Session } from "./session.ts";
import { loadClaudeSdk, promptQueue, claudeBinary, claudeEnv } from "./sdk.ts";
import {
  approvalKind,
  APPROVAL_TITLES,
  summarizeTool,
  sessionPermissionUpdates,
  permissionMode,
  OTTER_TOOL_PREFIX,
} from "./permissions.ts";
import { handleMessage } from "./messages.ts";

const SESSION_IDLE_MS = 15 * 60_000;

export function closeSession(
  sessions: Sessions,
  session: Session,
  reason: "cancelled" | "unreachable" = "cancelled",
): void {
  if (session.closed) return;
  session.closed = true;
  session.idleTimer?.interruptUnsafe();
  if (sessions.get(session.sessionId) === session) sessions.delete(session.sessionId);

  const turn = session.turn;
  if (turn) {
    turn.settle?.interruptUnsafe();
    for (const pending of turn.approvals.values())
      Deferred.doneUnsafe(pending, Effect.succeed("cancel"));
    turn.emit({ requestId: turn.requestId, type: "error", message: reason });
    turn.finish();
  }
  Effect.runFork(Scope.close(session.scope, Exit.void));
}

export function armIdle(sessions: Sessions, session: Session): void {
  session.idleTimer?.interruptUnsafe();
  session.idleTimer = session.activity.after(SESSION_IDLE_MS, () => {
    if (!session.turn) closeSession(sessions, session);
  });
}

export const openSession = Effect.fnUntraced(function* (
  sessions: Sessions,
  settings: ClaudeSettings,
  sessionId: string | undefined,
  activity: AgentActivity,
) {
  const launchKey = JSON.stringify([
    settings.binaryPath,
    settings.homePath,
    settings.reasoningEffort,
    settings.serviceTier,
  ]);
  const existing = sessionId ? sessions.get(sessionId) : undefined;
  if (existing && !existing.closed && existing.launchKey === launchKey) return existing;
  if (existing) closeSession(sessions, existing);

  yield* attempt(() => ensureShellPath());
  const cwd = yield* attempt(() => agentWorkspace());
  const id = sessionId ?? randomUUID();
  const { query } = yield* attempt(loadClaudeSdk);
  const attachments = yield* attempt(() => attachmentsDir());
  const scope = yield* Scope.make();
  return yield* Effect.gen(function* () {
    const prompts = yield* Effect.acquireRelease(Effect.sync(promptQueue), (q) =>
      Effect.sync(() => q.close()),
    );
    const mode = settings.runtimeMode;
    let active: Session | undefined;
    const tools = yield* Effect.acquireRelease(
      attempt(() =>
        toolAccess({
          mode: () => active?.mode ?? mode,
          turn: () => active?.turn ?? null,
        }),
      ),
      (tools) => Effect.sync(() => tools.revoke()),
    );

    const canUseTool: CanUseTool = async (toolName, input, options): Promise<PermissionResult> => {
      const turn = active?.turn;
      if (!turn || active?.closed || activity.closed || options.signal.aborted)
        return { behavior: "deny", message: "Session closed." };
      if (active?.mode === "full-access") return { behavior: "allow", updatedInput: input };
      const approval: ApprovalRequest = {
        id: options.toolUseID || randomUUID(),
        kind: approvalKind(toolName),
        title: APPROVAL_TITLES[approvalKind(toolName)],
        detail: summarizeTool(toolName, input),
        ...(options.decisionReason ? { reason: options.decisionReason } : {}),
        choices: ["once", "session", "deny"],
      };
      const pending = Deferred.makeUnsafe<ApprovalDecision | "cancel">();
      turn.approvals.set(approval.id, pending);
      turn.emit({ requestId: turn.requestId, type: "approval", approval });
      const decision = await Effect.runPromise(Deferred.await(pending), {
        signal: options.signal,
      }).catch(() => "cancel" as const);
      turn.approvals.delete(approval.id);
      turn.emit({
        requestId: turn.requestId,
        type: "approvalResolved",
        approvalId: approval.id,
      });
      if (decision === "once") return { behavior: "allow", updatedInput: input };
      if (decision === "session" || decision === "always")
        return {
          behavior: "allow",
          updatedInput: input,
          updatedPermissions: sessionPermissionUpdates(toolName, options.suggestions),
        };
      return {
        behavior: "deny",
        message:
          decision === "cancel"
            ? "User cancelled tool execution."
            : "User declined tool execution.",
      };
    };

    const effort = settings.reasoningEffort as EffortLevel | "";
    const pm = permissionMode(mode);
    const options: ClaudeOptions = {
      cwd,
      pathToClaudeCodeExecutable: claudeBinary(settings),
      env: claudeEnv(settings),
      systemPrompt: {
        type: "preset",
        preset: "claude_code",
        append: AGENT_INSTRUCTIONS,
      },
      settingSources: ["user", "project", "local"],
      ...(settings.model ? { model: settings.model } : {}),
      ...(effort ? { effort } : {}),
      ...(settings.serviceTier === "fast" ? { settings: { fastMode: true } } : {}),
      permissionMode: pm,
      ...(pm === "bypassPermissions" ? { allowDangerouslySkipPermissions: true } : {}),
      ...(sessionId ? { resume: sessionId } : { sessionId: id }),
      includePartialMessages: true,
      additionalDirectories: [attachments],
      mcpServers: {
        // In the prompt from the start, rather than found through ToolSearch.
        [MCP_SERVER_NAME]: {
          type: "http",
          url: tools.url,
          headers: tools.headers,
          alwaysLoad: true,
        },
      },
      // The tools ask the user themselves before changing a mailbox.
      allowedTools: [`${OTTER_TOOL_PREFIX}*`],
      canUseTool,
      stderr: (line: string) => {
        if (/error|auth|login|keychain|credential/i.test(line))
          logger.info("agent", "claude stderr", { line: line.slice(0, 300) });
      },
    };

    const running = yield* Effect.acquireRelease(
      evaluate(() => query({ prompt: prompts.messages, options })),
      (q) => evaluate(() => q.close()).pipe(Effect.ignore),
    );
    active = {
      sessionId: id,
      query: running,
      prompts,
      activity,
      turn: null,
      launchKey,
      mode,
      model: settings.model,
      idleTimer: null,
      closed: false,
      scope,
      hiddenTools: new Set<string>(),
    };
    const session = active;
    sessions.set(id, session);
    activity.run(
      Stream.fromAsyncIterable(session.query, (error) => error).pipe(
        Stream.runForEach((message) => Effect.sync(() => handleMessage(session, message))),
        Effect.catch((error) =>
          Effect.sync(() => {
            if (!session.closed)
              logger.info("agent", "claude session ended", { error: String(error) });
          }),
        ),
        Effect.ensuring(Effect.sync(() => closeSession(sessions, session, "unreachable"))),
      ),
    );
    return session;
  }).pipe(
    Scope.provide(scope),
    Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
  );
});

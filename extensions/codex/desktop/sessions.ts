import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as Data from "effect/Data";
import * as S from "effect/Schema";

import * as Effect from "effect/Effect";
import { CodexAppServer, type CodexSpawnError } from "./codex-app-server.ts";
import {
  AGENT_INSTRUCTIONS,
  MCP_SERVER_NAME,
  agentWorkspace,
  logger,
  toolAccess,
} from "@otter/otter-desktop/extension-kit";
import { type CodexSettings } from "./settings.ts";
import { type Sessions, type Session } from "./session.ts";
import { threadConfig, handleServerRequest } from "./permissions.ts";
import { REQUEST_TIMEOUT_MS } from "./timeouts.ts";
import { handleNotification } from "./messages.ts";

const SESSION_IDLE_MS = 15 * 60_000;

export function stopSession(sessions: Sessions, session: Session): void {
  session.idleTimer?.interruptUnsafe();
  if (sessions.get(session.threadId) === session) sessions.delete(session.threadId);
  Effect.runFork(Scope.close(session.scope, Exit.void));
}

export function armIdle(sessions: Sessions, session: Session): void {
  session.idleTimer?.interruptUnsafe();
  if (!session.server.alive || sessions.get(session.threadId) !== session) return;
  session.idleTimer = Effect.runFork(
    Effect.sync(() => {
      if (!session.turn) stopSession(sessions, session);
    }).pipe(Effect.delay(SESSION_IDLE_MS)),
  );
}

function isMissingThread(error: unknown): boolean {
  const message = String(error instanceof Error ? error.message : error).toLowerCase();
  return (
    message.includes("thread") &&
    [
      "not found",
      "missing thread",
      "no such thread",
      "unknown thread",
      "does not exist",
      "no rollout found",
    ].some((needle) => message.includes(needle))
  );
}

class MissingThread extends Data.TaggedError("MissingThread") {}
const thread = S.Struct({ thread: S.Struct({ id: S.String }) });
const readThread = S.decodeUnknownEffect(thread);

export const openSession = Effect.fnUntraced(function* (
  sessions: Sessions,
  settings: CodexSettings,
  sessionId: string | undefined,
): Effect.fn.Return<Session, Error | CodexSpawnError> {
  const existing = sessionId ? sessions.get(sessionId) : undefined;
  if (existing?.server.alive) return existing;
  const scope = yield* Scope.make();
  return yield* Effect.gen(function* () {
    const cwd = yield* agentWorkspace;
    const current: { session?: Session } = {};
    const tools = yield* Effect.acquireRelease(
      toolAccess({
        mode: () => current.session?.mode ?? settings.runtimeMode,
        turn: () => current.session?.turn ?? null,
      }),
      (tools) => Effect.sync(() => tools.revoke()),
    );
    const server = yield* CodexAppServer.start(settings, cwd);
    const params = {
      cwd,
      ...threadConfig(settings),
      ...(settings.model ? { model: settings.model } : {}),
      developerInstructions: AGENT_INSTRUCTIONS,
      config: {
        mcp_servers: {
          [MCP_SERVER_NAME]: {
            url: tools.url,
            http_headers: tools.headers,
            default_tools_approval_mode: "approve",
            tool_timeout_sec: 3600,
          },
        },
      },
    };
    const start = server.request("thread/start", params, REQUEST_TIMEOUT_MS, readThread);
    const resume = server
      .request(
        "thread/resume",
        { threadId: sessionId, ...params, excludeTurns: true },
        REQUEST_TIMEOUT_MS,
        readThread,
      )
      .pipe(
        Effect.mapError((error): Error | MissingThread =>
          isMissingThread(error) ? new MissingThread() : error,
        ),
        Effect.catchTag("MissingThread", () => {
          logger.info("agent", "codex thread gone, starting fresh", { sessionId });
          return start;
        }),
      );
    const opened = yield* sessionId ? resume : start;
    const threadId = opened.thread.id;
    const session: Session = {
      scope,
      server,
      threadId,
      turn: null,
      idleTimer: null,
      mode: settings.runtimeMode,
      tools,
    };
    current.session = session;
    server.onNotification = (message) => handleNotification(session, message);
    server.onServerRequest = (request) => handleServerRequest(session, request);
    server.onExit = (code) => {
      session.idleTimer?.interruptUnsafe();
      if (sessions.get(threadId) === session) sessions.delete(threadId);
      Effect.runFork(Scope.close(scope, Exit.void));
      const turn = session.turn;
      session.turn = null;
      if (turn) {
        logger.info("agent", "codex exited mid-turn", { code });
        turn.emit({
          requestId: turn.requestId,
          type: "error",
          message: "unreachable",
        });
        turn.finish();
      }
    };
    sessions.set(threadId, session);
    return session;
  }).pipe(
    Scope.provide(scope),
    Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
  );
});

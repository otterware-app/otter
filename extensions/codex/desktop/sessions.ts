import * as Effect from "effect/Effect";
import { CodexAppServer } from "./codex-app-server.ts";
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
  session.server.kill();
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

export async function openSession(
  sessions: Sessions,
  settings: CodexSettings,
  sessionId: string | undefined,
  signal: AbortSignal,
): Promise<Session> {
  signal.throwIfAborted();
  const existing = sessionId ? sessions.get(sessionId) : undefined;
  if (existing?.server.alive) return existing;

  const cwd = await agentWorkspace();
  const current: { session?: Session } = {};
  const tools = await toolAccess({
    mode: () => current.session?.mode ?? settings.runtimeMode,
    turn: () => current.session?.turn ?? null,
  });
  const server = await CodexAppServer.start(settings, cwd, signal).catch((error: unknown) => {
    tools.revoke();
    throw error;
  });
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
  let threadId: string;
  const stop = () => server.kill();
  signal.addEventListener("abort", stop, { once: true });
  try {
    signal.throwIfAborted();
    const opened = sessionId
      ? await server
          .request<{ thread: { id: string } }>(
            "thread/resume",
            { threadId: sessionId, ...params, excludeTurns: true },
            REQUEST_TIMEOUT_MS,
          )
          .catch((error: unknown) => {
            if (!isMissingThread(error)) throw error;
            logger.info("agent", "codex thread gone, starting fresh", {
              sessionId,
            });
            return server.request<{ thread: { id: string } }>(
              "thread/start",
              params,
              REQUEST_TIMEOUT_MS,
            );
          })
      : await server.request<{ thread: { id: string } }>(
          "thread/start",
          params,
          REQUEST_TIMEOUT_MS,
        );
    signal.throwIfAborted();
    threadId = opened.thread.id;
  } catch (error) {
    server.kill();
    tools.revoke();
    throw error;
  } finally {
    signal.removeEventListener("abort", stop);
  }

  const session: Session = {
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
    tools.revoke();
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
}

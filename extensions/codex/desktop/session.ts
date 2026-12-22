import type * as Scope from "effect/Scope";
import type * as Fiber from "effect/Fiber";
import { CodexAppServer, type ServerRequest } from "./codex-app-server.ts";
import { TextStream } from "@otter/core/extension-kit";
import { type ToolAccess } from "@otter/otter-desktop/extension-kit";
import type { Emit, RuntimeMode } from "@otter/core/extension-kit";

export type ActiveTurn = {
  requestId: string;
  emit: Emit;
  turnId: string | null;
  cancelRequested: boolean;
  interruptSent?: boolean;
  text: TextStream;
  error: string | null;
  approvals: Map<string, ServerRequest>;
  finish: () => void;
};

export type Session = {
  scope: Scope.Closeable;
  server: CodexAppServer;
  threadId: string;
  turn: ActiveTurn | null;
  idleTimer: Fiber.Fiber<void> | null;
  mode: RuntimeMode;
  tools: ToolAccess;
};

/** One agent's open sessions, by thread id. */
export type Sessions = Map<string, Session>;

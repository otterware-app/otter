import type * as Scope from "effect/Scope";
import * as Deferred from "effect/Deferred";
import type * as Fiber from "effect/Fiber";
import type { Query } from "@anthropic-ai/claude-agent-sdk";

import { type AgentActivity, TextStream } from "@otter/core/extension-kit";
import type { ApprovalDecision, Emit, RuntimeMode } from "@otter/core/extension-kit";
import { promptQueue } from "./sdk.ts";

type PendingApproval = Deferred.Deferred<ApprovalDecision | "cancel">;

export type ActiveTurn = {
  requestId: string;
  /** The chat doesn't have this session's id yet. */
  startsSession: boolean;
  emit: Emit;
  text: TextStream;
  approvals: Map<string, PendingApproval>;
  steers: number;
  settle: Fiber.Fiber<void> | null;
  finish: () => void;
};

export type Session = {
  sessionId: string;
  query: Query;
  prompts: ReturnType<typeof promptQueue>;
  activity: AgentActivity;
  turn: ActiveTurn | null;
  /** Launch options a live query can't change (a change reopens the session). */
  launchKey: string;
  mode: RuntimeMode;
  model: string;
  idleTimer: Fiber.Fiber<void> | null;
  closed: boolean;
  scope: Scope.Closeable;
  /** Tool uses the chat doesn't show (Claude's own bookkeeping), so their results aren't shown either. */
  hiddenTools: Set<string>;
};

/** One agent's open sessions, by id. */
export type Sessions = Map<string, Session>;

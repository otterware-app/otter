import { recordKey } from "@otter/contracts/formats";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import { AccountChanged, activeAccountDataId } from "@otter/runtime/account-copy";
import { backendState } from "@otter/runtime/scope";
import { evaluate } from "@otter/runtime/effects";
import { localState } from "@otter/runtime/local-state";
import { logger } from "@otter/runtime/logger";
import { toolChanges } from "@otter/runtime/observers";
import { throwIfAborted } from "@otter/runtime/pool";
import { turnChat } from "../turn-chats.ts";
import type { ApprovalDecision, ApprovalRequest } from "@otter/contracts/agent-provider";
import type { AgentTool, ToolCaller } from "@otter/runtime/tools";

type Decision = ApprovalDecision | "cancel";
type Pending = { caller: ToolCaller; requestId: string; decision: Deferred.Deferred<Decision> };
const pending = backendState(() => new Map<string, Pending>());
type Permission = { chat?: string; current: () => boolean; tools: Set<string> };
const allowed = new WeakMap<ToolCaller, Permission>();

const KEPT_CHATS = 500;
const permissions = S.Record(recordKey, S.mutable(S.Array(S.String))).pipe(
  S.catchDecoding(() => Effect.sync(() => Option.some({}))),
);
const approvals = localState<Record<string, string[]>>(
  "tool-approvals.json",
  S.decodeUnknownSync(permissions),
);

function allowForChat(chatId: string, key: string, stillActive: Effect.Effect<void, Error>) {
  return approvals
    .modify((all) => {
      const { [chatId]: previous, ...others } = all;
      const updated = { ...others, [chatId]: [...new Set([...(previous ?? []), key])] };
      return [undefined, Object.fromEntries(Object.entries(updated).slice(-KEPT_CHATS))];
    }, stillActive)
    .pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          logger.info("agent", "tool approval not kept", { error: error.message });
        }),
      ),
    );
}

export function answerToolApproval(
  approvalId: string,
  decision: ApprovalDecision,
  requestId?: string,
): boolean {
  const waiting = pending.current().get(approvalId);
  if (waiting && requestId && waiting.requestId !== requestId) return false;
  return !!waiting && Deferred.doneUnsafe(waiting.decision, Effect.succeed(decision));
}

export function cancelToolApprovals(caller?: ToolCaller): void {
  for (const waiting of pending.current().values())
    if (!caller || waiting.caller === caller)
      Deferred.doneUnsafe(waiting.decision, Effect.succeed("cancel"));
}

export const confirm = Effect.fn("Agents.confirm")(function* (
  tool: Pick<AgentTool, "name" | "title"> & { approval?: string },
  caller: ToolCaller,
  detail: string,
  turn: ReturnType<ToolCaller["turn"]>,
  current: () => boolean,
  checkAccess: Effect.Effect<void, Error>,
  signal?: AbortSignal,
) {
  const check = () => {
    if (!current()) throw new AccountChanged();
    throwIfAborted(signal);
    if (turn && turn.requestId !== caller.turn()?.requestId)
      throw new Error("Stopped by the user.");
  };
  const stillActive = Effect.andThen(evaluate(check), checkAccess);
  yield* stillActive;
  const key = tool.approval ?? tool.name;
  const configured = yield* evaluate(() => caller.mode());
  const mode = typeof configured === "string" ? configured : yield* configured;
  yield* stillActive;
  if (mode === "full-access") return;
  if (!turn) return yield* Effect.fail(new Error("No one is there to approve this."));
  const chat = turnChat(turn.requestId);
  const chatId = chat && JSON.stringify([activeAccountDataId(), chat]);
  const permission = allowed.get(caller);
  const granted =
    permission?.current() && permission.chat === chatId ? permission.tools : undefined;
  if (granted?.has(key)) return;
  if (chatId) {
    const byChat = yield* approvals.read;
    yield* stillActive;
    if (byChat[chatId]?.includes(key)) return;
  }
  const approval: ApprovalRequest = {
    id: crypto.randomUUID(),
    kind: "tool",
    title: tool.title,
    detail,
    choices: ["once", "session", "deny"],
  };
  const decision = yield* Deferred.make<Decision>();
  const cancel = () => {
    Deferred.doneUnsafe(decision, Effect.succeed("cancel"));
  };
  const waiting = yield* pending;
  const run = yield* FiberSet.makeRuntime();
  const unsubscribe = toolChanges.subscribe(() => {
    run(Effect.catch(checkAccess, () => Effect.sync(cancel)));
  });
  const answer = yield* Effect.gen(function* () {
    waiting.set(approval.id, { caller, requestId: turn.requestId, decision });
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    else
      yield* evaluate(() => turn.emit({ requestId: turn.requestId, type: "approval", approval }));
    return yield* Deferred.await(decision);
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        unsubscribe();
        waiting.delete(approval.id);
        signal?.removeEventListener("abort", cancel);
        if (current())
          turn.emit({
            requestId: turn.requestId,
            type: "approvalResolved",
            approvalId: approval.id,
          });
      }),
    ),
  );
  yield* stillActive;
  if (answer === "session" || answer === "always") {
    const tools = granted ?? new Set<string>();
    allowed.set(caller, { chat: chatId, current, tools: tools.add(key) });
    if (chatId) yield* allowForChat(chatId, key, stillActive);
    yield* stillActive;
  } else if (answer !== "once") {
    return yield* Effect.fail(
      new Error(answer === "cancel" ? "Stopped by the user." : "The user declined."),
    );
  }
}, Effect.scoped);

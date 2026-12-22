import { openClawStep } from "@otter/core/extension-kit";
import { spawnedBy, type Turn } from "./run-state.ts";
import { COMPACTION, toolOutput, UNSHOWN_TOOLS } from "./transcript.ts";

export function createSteps(turn: Turn) {
  const { requestId, emit } = turn;
  const started = new Set<string>();
  const ended = new Set<string>();
  const endedWithOutput = new Set<string>();
  const unshown = new Set<string>();
  const missingResult = new Set<string>();
  const compactions = new Set<string>();

  const isToolCallWrapper = (id: string | undefined) => Boolean(id?.startsWith("tool_call:"));

  function start(id: string | undefined, name: string, args: unknown): void {
    if (isToolCallWrapper(id) || (id && started.has(id))) return;
    const isUnshown = UNSHOWN_TOOLS.has(name);
    if (id) {
      started.add(id);
      (isUnshown ? unshown : missingResult).add(id);
    }
    if (isUnshown) return;
    turn.spawned.push(...spawnedBy(name, args));
    turn.text.boundary();
    emit({ requestId, type: "tool", id, step: openClawStep(name, args) });
  }

  function recordEnd(id: string, hasOutput: boolean, hasResult: boolean): void {
    ended.add(id);
    if (hasOutput) endedWithOutput.add(id);
    if (hasResult) missingResult.delete(id);
    else missingResult.add(id);
  }

  function end(id: string | undefined, failed: boolean, result?: unknown): void {
    if (isToolCallWrapper(id)) return;
    const output = toolOutput(result);
    if (id) {
      const addsNothing = endedWithOutput.has(id) || (ended.has(id) && !output);
      if (unshown.has(id) || addsNothing) return;
      recordEnd(id, Boolean(output), result !== undefined);
    }
    emit({
      requestId,
      type: "toolResult",
      id,
      output: output || (failed ? "(failed)" : "(done)"),
    });
  }

  function startCompaction(id: string): void {
    if (compactions.has(id)) return;
    compactions.add(id);
    emit({ requestId, type: "tool", id, step: COMPACTION });
  }

  function endCompaction(id: string, output = ""): void {
    startCompaction(id);
    emit({ requestId, type: "toolResult", id, output });
  }

  return {
    start,
    end,
    startCompaction,
    endCompaction,
    needTranscript: () => missingResult.size > 0,
  };
}

export type Steps = ReturnType<typeof createSteps>;

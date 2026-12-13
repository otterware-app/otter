import { localState, logger, type AgentId } from "@otter/core/extension-kit";
import * as Effect from "effect/Effect";

type Kept = { runId: string; sessionId: string; at: number };
type KeptRuns = Record<AgentId, Record<string, Kept>>;

// The gateway retains a run for one day. The device file is shared by every Hermes agent.
const KEPT_MS = 24 * 60 * 60 * 1000;
const saved = localState<KeptRuns>("hermes-runs.json", (stored) => stored ?? {});

function saveKept(agent: AgentId, change: (runs: Record<string, Kept>) => void) {
  return Effect.runPromise(
    saved
      .modify((current) => {
        const all = { ...current, [agent]: { ...current[agent] } };
        change(all[agent]);
        const since = Date.now() - KEPT_MS;
        const next: KeptRuns = {};
        for (const [id, runs] of Object.entries(all)) {
          const active = Object.entries(runs).filter(([, run]) => run.at > since);
          if (active.length) next[id] = Object.fromEntries(active);
        }
        return [undefined, next];
      })
      .pipe(
        Effect.catch((error) =>
          Effect.sync(() =>
            logger.info("agent", "hermes runs not saved", { error: String(error) }),
          ),
        ),
      ),
  );
}

export const keepRun = (agent: AgentId, requestId: string, run: Kept) =>
  saveKept(agent, (runs) => {
    runs[requestId] = run;
  });

export const forgetRun = (agent: AgentId, requestId: string) =>
  saveKept(agent, (runs) => {
    delete runs[requestId];
  });

export function keptRun(agent: AgentId, requestId: string): Promise<Kept | undefined> {
  return Effect.runPromise(saved.modify((all) => [all[agent]?.[requestId], all]));
}

import { localState, logger, type AgentId } from "@otter/core/extension-kit";
import * as Effect from "effect/Effect";
import { z } from "zod";

const kept = z.looseObject({
  runId: z.string(),
  sessionId: z.string(),
  at: z.number(),
  after: z.number().optional(),
});
type Kept = z.infer<typeof kept>;
const agentRuns = z
  .record(z.string(), kept.nullable().catch(null))
  .transform((runs) =>
    Object.fromEntries(
      Object.entries(runs).filter((entry): entry is [string, Kept] => entry[1] !== null),
    ),
  );
const records = z.record(z.string(), agentRuns.catch({}));
type KeptRuns = Record<AgentId, Record<string, Kept>>;

// The gateway retains a run for one day. The device file is shared by every Hermes agent.
const KEPT_MS = 24 * 60 * 60 * 1000;
const saved = localState<KeptRuns>(
  "hermes-runs.json",
  (stored) => records.safeParse(stored).data ?? {},
);

function saveKept(agent: AgentId, change: (runs: Record<string, Kept>) => void) {
  return saved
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
    .pipe(Effect.orElseSucceed(() => logger.info("agent", "hermes runs not saved")));
}

export const keepRun = (agent: AgentId, requestId: string, run: Kept) =>
  saveKept(agent, (runs) => {
    runs[requestId] = run;
  });

export const forgetRun = (agent: AgentId, requestId: string) =>
  saveKept(agent, (runs) => {
    delete runs[requestId];
  });

export function keptRun(agent: AgentId, requestId: string) {
  return saved.modify((all) => [all[agent]?.[requestId], all]);
}

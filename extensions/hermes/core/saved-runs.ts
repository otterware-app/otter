import { localState, logger, type AgentId } from "@otter/core/extension-kit";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import * as G from "effect/SchemaGetter";
import { recordKey } from "@otter/contracts/formats";

const kept = S.StructWithRest(
  S.Struct({ runId: S.String, sessionId: S.String, at: S.Finite, after: S.optional(S.Finite) }),
  [S.Record(recordKey, S.Unknown)],
);
type Kept = typeof kept.Type;
const agentRuns = S.Record(
  recordKey,
  S.NullOr(kept).pipe(S.catchDecoding(() => Effect.succeed(Option.some(null)))),
).pipe(
  S.decodeTo(S.Record(recordKey, kept), {
    decode: G.transform((runs) =>
      Object.fromEntries(
        Object.entries(runs).filter((entry): entry is [string, Kept] => entry[1] !== null),
      ),
    ),
    encode: G.passthroughSubtype(),
  }),
);
const records = S.Record(
  recordKey,
  agentRuns.pipe(S.catchDecoding(() => Effect.succeed(Option.some({})))),
);
const readRecords = S.decodeUnknownOption(records);
type KeptRuns = Record<AgentId, Record<string, Kept>>;

// The gateway retains a run for one day. The device file is shared by every Hermes agent.
const KEPT_MS = 24 * 60 * 60 * 1000;
const saved = localState<KeptRuns>(
  "hermes-runs.json",
  (stored) => Option.getOrUndefined(readRecords(stored)) ?? {},
);

const saveKept = Effect.fnUntraced(function* (
  agent: AgentId,
  change: (runs: Record<string, Kept>) => void,
) {
  const since = (yield* Clock.currentTimeMillis) - KEPT_MS;
  yield* saved
    .modify((current) => {
      const all = { ...current, [agent]: { ...current[agent] } };
      change(all[agent]);
      const next: KeptRuns = {};
      for (const [id, runs] of Object.entries(all)) {
        const active = Object.entries(runs).filter(([, run]) => run.at > since);
        if (active.length) next[id] = Object.fromEntries(active);
      }
      return [undefined, next];
    })
    .pipe(Effect.orElseSucceed(() => logger.info("agent", "hermes runs not saved")));
});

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

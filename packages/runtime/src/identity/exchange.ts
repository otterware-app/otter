import { readableItems } from "@otter/shared/schema";
import * as S from "effect/Schema";
import {
  agentKey,
  secretKey,
  type AgentChange,
  type AgentMutation,
  type AgentRecord,
  type AgentSyncResponse,
} from "@otter/contracts/agent-sync";
import * as Effect from "effect/Effect";
import { registeredAgents } from "../extensions.ts";
import { logger } from "../logger.ts";
import { applyPage, store, touching, type Touched } from "./account-replica.ts";
import { accountDb, ownId, setState, state } from "./account-store.ts";
import { withSecretWrite, maskSecrets } from "./agent-secrets.ts";
import { relayRequest, RelayError } from "./otter-account.ts";
import { acknowledge, nextBatch, openBatch } from "./outbox.ts";
import { clearUnusedSecrets } from "./outbox-secrets.ts";

const syncResponse = S.Struct({
  version: S.Finite,
  lastMutationId: S.Finite,
  more: S.Boolean,
  changes: readableItems(S.Struct({ key: S.String, value: S.Unknown })),
});
// The relay pages keys independently, including an agent's address and credentials.
// Keep only those entries in memory until a complete set has arrived. If connectivity
// drops, the saved cursor still points before the first withheld entry.
function pageChanges(pending: Map<string, AgentChange>, response: AgentSyncResponse) {
  const ready: AgentChange[] = [];
  for (const change of response.changes) {
    if (/^(?:agent|agent-device|secret)\//.test(change.key) || change.key === "selected")
      pending.set(change.key, change);
    else ready.push(change);
  }
  if (!response.more) {
    for (const change of pending.values()) ready.push(change);
    pending.clear();
  }
  return ready;
}

const refusedSecrets = Effect.fnUntraced(function* (changes: AgentMutation[]) {
  const local = yield* store(touching());
  const keys = new Set<string>();
  for (const change of changes) {
    if (change.op === "secret.set") keys.add(secretKey(change.agent, change.name));
    if (change.op !== "agent.set" && change.op !== "agent.device") continue;
    const agent = (yield* local.get(agentKey(change.id))) as AgentRecord | null;
    const type = agent && registeredAgents("all").get(agent.kind);
    if (type?.restartFields?.some((field) => field in (change.settings ?? {})))
      for (const name of type.secrets ?? []) keys.add(secretKey(change.id, name));
  }
  return keys;
});
const readSyncResponse = S.decodeUnknownEffect(syncResponse);

export const exchange = Effect.fn("Identity.exchange")(function* (
  current: Effect.Effect<boolean, Error>,
  settle: (touched: Touched, remote: boolean) => Effect.Effect<void, Error>,
) {
  let oneByOne = false;
  const sql = yield* accountDb;
  const pending = new Map<string, AgentChange>();
  let since = (yield* state("version")) ?? 0;
  while (yield* current) {
    const client = yield* ownId("client");
    const { mutations: queued, groups } = yield* nextBatch(oneByOne, client, since);
    const sending = queued.at(-1)?.id ?? 0;
    if (sending > ((yield* state("sent")) ?? 0)) yield* setState("sent", sending);
    const mutations = yield* openBatch(queued);
    if (!(yield* current)) return;
    const reply = yield* Effect.result(
      relayRequest<unknown>("POST", "/v1/agent-sync", { client, since, mutations }),
    );
    if (!(yield* current)) return;
    if (reply._tag === "Failure") {
      const err = reply.failure;
      if (!(err instanceof RelayError && [400, 413].includes(err.status)) || !groups)
        return yield* Effect.fail(err);
      if (groups > 1) oneByOne = true;
      else {
        logger.failure("agent-sync", "The relay refused a change; it's dropped", err, {
          phase: "sync",
        });
        // Rebuild the copy from the relay under the changes still waiting to go.
        yield* withSecretWrite(
          Effect.gen(function* () {
            if (!(yield* current)) return;
            const revoked = yield* refusedSecrets(mutations.map((m) => m.mutation));
            yield* sql.withTransaction(
              Effect.gen(function* () {
                yield* acknowledge(sending);
                yield* maskSecrets(revoked, sending);
                yield* sql`INSERT OR IGNORE INTO agent_unconfirmed SELECT key FROM agent_entries`;
                yield* setState("version", 0);
              }),
            );
            yield* clearUnusedSecrets;
          }),
        );
        pending.clear();
        since = 0;
      }
      continue;
    }
    oneByOne = false;
    const response = yield* readSyncResponse(reply.success);
    since = response.version;
    const changes = pageChanges(pending, response);
    yield* withSecretWrite(
      Effect.gen(function* () {
        if (!(yield* current)) return;
        const touched = yield* applyPage(changes, response.lastMutationId, !response.more);
        yield* settle(touched, true);
        if ((yield* current) && !pending.size) yield* setState("version", since);
        yield* clearUnusedSecrets;
      }),
    );
    if (!(yield* current)) return;
    if (!response.more && !(yield* sql`SELECT 1 FROM agent_outbox LIMIT 1`).length) return;
  }
});

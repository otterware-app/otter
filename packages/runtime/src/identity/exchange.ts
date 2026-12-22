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
import { evaluate } from "../effects.ts";
import { registeredAgents } from "../extensions.ts";
import { logger } from "../logger.ts";
import type { SqlDatabase } from "../platform.ts";
import { applyPage, store, touching, type Touched } from "./account-replica.ts";
import { accountDb, ownId, setState, state, transaction } from "./account-store.ts";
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

function refusedSecrets(db: SqlDatabase, changes: AgentMutation[]) {
  const local = store(db, touching());
  const keys = new Set<string>();
  for (const change of changes) {
    if (change.op === "secret.set") keys.add(secretKey(change.agent, change.name));
    if (change.op !== "agent.set" && change.op !== "agent.device") continue;
    const agent = local.get(agentKey(change.id)) as AgentRecord | null;
    const type = agent && registeredAgents("all").get(agent.kind);
    if (type?.restartFields?.some((field) => field in (change.settings ?? {})))
      for (const name of type.secrets ?? []) keys.add(secretKey(change.id, name));
  }
  return keys;
}
const readSyncResponse = S.decodeUnknownEffect(syncResponse);

export const exchange = Effect.fn("Identity.exchange")(function* (
  current: () => boolean,
  settle: (db: SqlDatabase, touched: Touched, remote: boolean) => Effect.Effect<void, Error>,
) {
  let oneByOne = false;
  const db = accountDb();
  const pending = new Map<string, AgentChange>();
  let since = state<number>("version") ?? 0;
  while (current()) {
    const client = ownId("client");
    const { mutations: queued, groups } = yield* evaluate(() =>
      nextBatch(db, oneByOne, client, since),
    );
    const sending = queued.at(-1)?.id ?? 0;
    if (sending > (state<number>("sent") ?? 0)) setState("sent", sending);
    const mutations = yield* openBatch(queued);
    if (!current()) return;
    const reply = yield* Effect.result(
      relayRequest<unknown>("POST", "/v1/agent-sync", { client, since, mutations }),
    );
    if (!current()) return;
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
            if (!current()) return;
            const revoked = refusedSecrets(
              db,
              mutations.map((m) => m.mutation),
            );
            yield* evaluate(() =>
              transaction(db, () => {
                acknowledge(db, sending);
                maskSecrets(revoked, sending);
                db.exec("INSERT OR IGNORE INTO agent_unconfirmed SELECT key FROM agent_entries");
                setState("version", 0);
              }),
            );
            yield* clearUnusedSecrets(db);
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
        if (!current()) return;
        const touched = yield* evaluate(() =>
          applyPage(db, changes, response.lastMutationId, !response.more),
        );
        yield* settle(db, touched, true);
        if (current() && !pending.size) yield* evaluate(() => setState("version", since));
        yield* clearUnusedSecrets(db);
      }),
    );
    if (!current()) return;
    if (!response.more && !db.prepare("SELECT 1 FROM agent_outbox LIMIT 1").get()) return;
  }
});

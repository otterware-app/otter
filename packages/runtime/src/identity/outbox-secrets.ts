import { attempt, evaluate } from "../effects.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import type { AgentMutation } from "@otter/contracts/agent-sync";
import { logger } from "../logger.ts";
import { platform, type SqlDatabase } from "../platform.ts";
import { save, savedAs, state } from "./account-store.ts";

type Protected = {
  op: "secret.set";
  agent: string;
  name: string;
  secretRef: string;
  bytes: number;
};
export type StoredMutation = AgentMutation | Protected;

const queuedFor = S.NullOr(
  S.Struct({ agent: S.String, name: S.String, copy: S.NullOr(S.String) }),
).pipe(S.catchDecoding(() => Effect.succeed(Option.some(null))));

const PREFIX = "outbox-secret:";

// The relay may already have applied this id. Retain the exact version, even if
// the agent is reconnected before the acknowledgement arrives.
export const protectChanges = Effect.fnUntraced(function* (
  mutations: AgentMutation[],
  current: () => boolean,
) {
  const stored: StoredMutation[] = [];
  for (const change of mutations) {
    if (change.op !== "secret.set" || change.value === null) {
      stored.push(change);
      continue;
    }
    if (!current()) return yield* Effect.fail(new Error("The Otter account changed."));
    const secretRef = PREFIX + crypto.randomUUID();
    const { value, ...fields } = change;
    const { agent, name } = fields;
    yield* evaluate(() => save(secretRef, { agent, name, copy: state("copy") }));
    yield* attempt(() => platform().secrets.set(secretRef, value));
    const bytes = new TextEncoder().encode(JSON.stringify(change)).byteLength;
    stored.push({ ...fields, secretRef, bytes });
  }
  return stored;
});

export const openChange = Effect.fnUntraced(function* (
  change: StoredMutation,
): Effect.fn.Return<AgentMutation, Error> {
  if (!("secretRef" in change)) return change;
  const { secretRef, bytes: _, ...fields } = change;
  const { agent, name } = fields;
  const binding = savedAs(secretRef, queuedFor);
  if (
    !secretRef.startsWith(PREFIX) ||
    binding?.agent !== agent ||
    binding.name !== name ||
    binding.copy !== state("copy")
  )
    return yield* Effect.fail(new Error("This queued credential belongs to another connection."));
  const value = yield* attempt(() => platform().secrets.get(secretRef));
  if (value === null) return yield* Effect.fail(new Error("A queued credential is unavailable."));
  return { ...fields, value };
});

// Reserve the reference before touching the keychain. A crash on either side
// of the SQLite commit then leaves an identifiable orphan for the next cleanup.
export const clearUnusedSecrets = Effect.fnUntraced(function* (db: SqlDatabase) {
  const refs = db
    .prepare("SELECT key FROM agent_sync_state WHERE key GLOB 'outbox-secret:*'")
    .all();
  if (!refs.length) return;
  const active = new Set(
    db
      .prepare(`
    SELECT json_extract(mutation, '$.secretRef') AS ref FROM agent_outbox
    WHERE json_type(mutation, '$.secretRef') = 'text'
  `)
      .all()
      .map((row) => row.ref),
  );
  for (const { key } of refs) {
    if (active.has(key)) continue;
    const outcome = yield* Effect.result(
      Effect.gen(function* () {
        yield* attempt(() => platform().secrets.delete(String(key)));
        yield* evaluate(() =>
          db.prepare("DELETE FROM agent_sync_state WHERE key = ?").run(String(key)),
        );
      }),
    );
    if (outcome._tag === "Failure") {
      const error = outcome.failure;
      logger.failure("agent-sync", "Couldn't clear a queued credential", error, {
        phase: "sync",
      });
    }
  }
});

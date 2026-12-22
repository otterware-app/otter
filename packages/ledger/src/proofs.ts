import * as Snapshots from "./snapshots.ts";
import * as Effect from "effect/Effect";
import type { LedgerResult } from "./sql.ts";
import { SqlClient } from "effect/sql/SqlClient";
import * as Rows from "./rows.ts";

import type { Actor, Proof, ProofMatch, ProofSays } from "@otter/contracts/accounting";

import type { Core } from "./core.ts";

import {
  type Changed,
  ENTRIES,
  type NewProof,
  PAIRED,
  PROVEN,
  type ProofState,
  type Recorder,
  notFound,
  squash,
} from "./store.ts";

/** Proof: the files that prove entries, what each says, and matching one to its entry. */
export function proofFunctions(core: Core) {
  const { now, newId, change, applyLayer, layerState, entriesById, entryRow, kinds } = core;

  const proofState = Effect.fnUntraced(function* (id: string): LedgerResult<ProofState | null> {
    const sql = yield* SqlClient;
    const row = Rows.proof(
      yield* sql`SELECT * FROM ledger_proofs WHERE id = ${id} AND removed = 0`,
    )[0];
    return row
      ? {
          name: row.name,
          contentType: row.content_type,
          size: row.size,
          sha256: row.sha256,
          source: row.source,
          origin: row.origin,
          says: saysOf(row),
        }
      : null;
  });

  const saysOf = (row: Rows.Proof): ProofSays | null =>
    row.amount_minor === null
      ? null
      : {
          amountMinor: row.amount_minor,
          currency: row.currency!,
          issuedOn: row.issued_on,
          merchant: row.merchant,
        };

  /** A removed proof keeps what it said, for when it comes back. */
  const applyProof = Effect.fnUntraced(function* (
    id: string,
    state: { says?: ProofSays | null } | null,
  ): LedgerResult<void> {
    const sql = yield* SqlClient;
    if (!state) return void (yield* sql`UPDATE ledger_proofs SET removed = 1 WHERE id = ${id}`);
    const says = state.says ?? null;
    yield* sql`UPDATE ledger_proofs SET removed = 0, amount_minor = ${says?.amountMinor ?? null}, currency = ${says?.currency ?? null}, issued_on = ${says?.issuedOn ?? null}, merchant = ${says?.merchant ?? null} WHERE id = ${id}`;
  });

  const PROOFS = `SELECT f.*, (SELECT COUNT(*) FROM ledger_proof_links k JOIN ledger_lines l ON l.id = k.line_id AND l.voided = 0
    WHERE k.proof_id = f.id) AS entries FROM ledger_proofs f WHERE f.removed = 0`;

  function toProof(row: Rows.ProofDetail): Proof {
    return {
      id: row.id,
      name: row.name,
      contentType: row.content_type,
      size: row.size,
      sha256: row.sha256,
      addedAt: new Date(row.added_at).toISOString(),
      addedBy: { id: row.actor_id, name: row.actor_name },
      source: row.source,
      origin: row.origin,
      entries: row.entries,
      says: saysOf(row),
    };
  }

  /** The workspace's proofs, newest first. `unmatched`: those attached to no entry yet. */
  const proofs = Effect.fnUntraced(function* (unmatched = false): LedgerResult<Proof[]> {
    const sql = yield* SqlClient;
    return Rows.proofDetail(
      yield* sql`${sql.literal(PROOFS)} ORDER BY f.added_at DESC, f.rowid DESC LIMIT 500`,
    )
      .map(toProof)
      .filter((proof) => !unmatched || proof.entries === 0);
  });

  const proof = Effect.fnUntraced(function* (id: string): LedgerResult<Proof> {
    const sql = yield* SqlClient;
    const row = Rows.proofDetail(yield* sql`${sql.literal(PROOFS)} AND f.id = ${id}`)[0];
    if (!row) return yield* notFound("The proof");
    return toProof(row);
  });

  const attach = Effect.fnUntraced(function* (
    record: Recorder,
    entryId: string,
    proofId: string,
  ): LedgerResult<void> {
    yield* entryRow(entryId);
    const { proofIds, proofMark } = (yield* layerState(entryId))!;
    const before = { proofIds, proofMark };
    if (before.proofIds.includes(proofId)) return;
    const after = { proofIds: [...before.proofIds, proofId], proofMark: null };
    yield* applyLayer(entryId, after);
    yield* record("layer", entryId, before, after);
  });

  /**
   * Keeps a proof whose bytes are already kept. The same bytes again are the same proof: nothing
   * is added, and it is only attached where it's asked to be.
   */
  const addProof = Effect.fnUntraced(function* (
    actor: Actor,
    input: NewProof,
  ): LedgerResult<Changed<Proof>> {
    const sql = yield* SqlClient;
    const known = Rows.proof(
      yield* sql`SELECT * FROM ledger_proofs WHERE sha256 = ${input.sha256}`,
    )[0];
    const id = known ? known.id : newId();
    const state: ProofState = {
      name: input.name,
      contentType: input.contentType,
      size: input.size,
      sha256: input.sha256,
      source: input.source,
      origin: input.origin,
      says: known ? saysOf(known) : null,
    };
    return yield* change(
      actor,
      () => `Added the proof ${input.name}`,
      (record) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient;
          if (!known)
            yield* sql`INSERT INTO ledger_proofs (id, name, content_type, size, sha256, added_at, actor_id, actor_name, source, origin)
             VALUES (${id}, ${state.name}, ${state.contentType}, ${state.size}, ${state.sha256}, ${now()}, ${actor.id}, ${actor.name}, ${state.source}, ${state.origin ? JSON.stringify(state.origin) : null})`;
          if (!known || known.removed === 1) {
            yield* applyProof(id, state);
            yield* record("proof", id, null, yield* proofState(id));
          }
          if (input.entryId) yield* attach(record, input.entryId, id);
          return yield* proof(id);
        }),
    );
  });

  /** The proof goes from the workspace and from every entry it was on. Its bytes stay until then purged. */
  const removeProof = Effect.fnUntraced(function* (
    actor: Actor,
    id: string,
  ): LedgerResult<Changed<null>> {
    const before = yield* proofState(id);
    if (!before) return yield* notFound("The proof");
    return yield* change(
      actor,
      () => `Removed the proof ${before.name}`,
      (record) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient;
          for (const row of Rows.linked(
            yield* sql`SELECT line_id FROM ledger_proof_links WHERE proof_id = ${id}`,
          )) {
            const line = row.line_id;
            const was = { proofIds: (yield* layerState(line))!.proofIds };
            const left = { proofIds: was.proofIds.filter((p) => p !== id) };
            yield* applyLayer(line, left);
            yield* record("layer", line, was, left);
          }
          yield* applyProof(id, null);
          yield* record("proof", id, before, null);
          return null;
        }),
    );
  });

  /** Notes what a proof says, or that nothing is known of it after all. */
  const describeProof = Effect.fnUntraced(function* (
    actor: Actor,
    id: string,
    says: ProofSays | null,
  ): LedgerResult<Changed<Proof>> {
    const before = yield* proofState(id);
    if (!before) return yield* notFound("The proof");
    return yield* change(
      actor,
      () => (says ? `Read the proof ${before.name}` : `Cleared what ${before.name} says`),
      (record) =>
        Effect.gen(function* () {
          const after = { ...before, says };
          yield* applyProof(id, after);
          yield* record("proof", id, before, after);
          return yield* proof(id);
        }),
    );
  });

  /**
   * For each waiting proof that has been read, the entry it looks to be for: the same amount in
   * its currency, booked from a week before the day on it to two months after (an invoice is paid
   * later), with no proof yet and none refused. Where several fit, the one that names its
   * merchant. Only where that leaves one entry, and no other proof wants it.
   */
  const proofMatches = Effect.fnUntraced(function* (): LedgerResult<ProofMatch[]> {
    const sql = yield* SqlClient;
    const waiting = (yield* proofs(true)).filter((p) => p.says).slice(0, 200);
    const wanted = new Map<string, Proof[]>();
    const entryOf = new Map<string, string>();
    for (const waits of waiting) {
      const says = waits.says!;
      const day = says.issuedOn ?? waits.addedAt.slice(0, 10);
      const rows = Rows.candidate(
        yield* sql`SELECT l.id, y.search FROM ${sql.literal(ENTRIES)}
         WHERE l.voided = 0 AND l.currency = ${says.currency} AND l.amount_minor IN (${-says.amountMinor}, ${says.amountMinor})
           AND l.booked_on BETWEEN date(${day}, ${says.issuedOn ? "-7 days" : "-60 days"}) AND date(${day}, ${says.issuedOn ? "+60 days" : "+7 days"})
           AND y.proof_mark IS NOT 'not_required' AND NOT ${sql.literal(PROVEN)} AND NOT ${sql.literal(PAIRED)}
         ORDER BY l.amount_minor, l.booked_on LIMIT 20`,
      );
      const words = squash(says.merchant)
        .split(/[^\p{L}\p{N}]+/u)
        .filter((word) => word.length > 2);
      const named = rows.filter((row) => words.some((word) => row.search.includes(word)));
      const found = rows.length === 1 ? rows : named.length === 1 ? named : [];
      if (!found.length) continue;
      const entry = String(found[0]!.id);
      entryOf.set(waits.id, entry);
      wanted.set(entry, [...(wanted.get(entry) ?? []), waits]);
    }
    const sure = waiting.filter((p) => wanted.get(entryOf.get(p.id) ?? "")?.length === 1);
    const found = yield* entriesById(sure.map((p) => entryOf.get(p.id)!));
    return sure.map((p) => ({ proof: p, entry: found.get(entryOf.get(p.id)!)! }));
  });

  /** Puts each proof on its entry, as one change. */
  const matchProofs = Effect.fnUntraced(function* (
    actor: Actor,
    pairs: readonly (readonly [proof: string, entry: string])[],
  ): LedgerResult<Changed<{ matched: number }>> {
    for (const [proofId] of pairs)
      if (!(yield* proofState(proofId))) return yield* notFound("The proof");
    return yield* change(
      actor,
      () => (pairs.length === 1 ? "Matched a receipt" : `Matched ${pairs.length} receipts`),
      (record) =>
        Effect.gen(function* () {
          for (const [proofId, entryId] of pairs) yield* attach(record, entryId, proofId);
          return { matched: pairs.length };
        }),
    );
  });

  kinds.proof = {
    state: proofState,
    apply: (id, state) => applyProof(id, Snapshots.proof(state)),
  };

  return {
    proofState,
    saysOf,
    applyProof,
    PROOFS,
    toProof,
    proofs,
    proof,
    attach,
    addProof,
    removeProof,
    describeProof,
    proofMatches,
    matchProofs,
  };
}

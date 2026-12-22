import type { Actor, Proof, ProofMatch, ProofSays } from "@otter/contracts/accounting";

import type { Core } from "./core.ts";
import { type SqlRow } from "./sql.ts";
import {
  type Changed,
  readRaw,
  ENTRIES,
  type LayerState,
  type NewProof,
  PAIRED,
  PROVEN,
  type ProofState,
  type Recorder,
  int,
  notFound,
  squash,
  text,
} from "./store.ts";

/** Proof: the files that prove entries, what each says, and matching one to its entry. */
export function proofFunctions(core: Core) {
  const { sql, now, newId, change, applyLayer, read, entriesById, entryRow, kinds } = core;

  function proofState(id: string): ProofState | null {
    const row = sql.all("SELECT * FROM ledger_proofs WHERE id = ? AND removed = 0", id)[0];
    return row
      ? {
          name: String(row.name),
          contentType: String(row.content_type),
          size: int(row.size),
          sha256: String(row.sha256),
          source: row.source as Proof["source"],
          origin: row.origin === null ? null : readRaw(String(row.origin)),
          says: saysOf(row),
        }
      : null;
  }

  const saysOf = (row: SqlRow): ProofSays | null =>
    row.amount_minor === null
      ? null
      : {
          amountMinor: int(row.amount_minor),
          currency: String(row.currency),
          issuedOn: text(row.issued_on),
          merchant: text(row.merchant),
        };

  /** A removed proof keeps what it said, for when it comes back. */
  function applyProof(id: string, state: ProofState | null): void {
    if (!state) return void sql.run("UPDATE ledger_proofs SET removed = 1 WHERE id = ?", id);
    const says = state.says ?? null;
    sql.run(
      "UPDATE ledger_proofs SET removed = 0, amount_minor = ?, currency = ?, issued_on = ?, merchant = ? WHERE id = ?",
      says?.amountMinor ?? null,
      says?.currency ?? null,
      says?.issuedOn ?? null,
      says?.merchant ?? null,
      id,
    );
  }

  const PROOFS = `SELECT f.*, (SELECT COUNT(*) FROM ledger_proof_links k JOIN ledger_lines l ON l.id = k.line_id AND l.voided = 0
    WHERE k.proof_id = f.id) AS entries FROM ledger_proofs f WHERE f.removed = 0`;

  function toProof(row: SqlRow): Proof {
    return {
      id: String(row.id),
      name: String(row.name),
      contentType: String(row.content_type),
      size: int(row.size),
      sha256: String(row.sha256),
      addedAt: new Date(int(row.added_at)).toISOString(),
      addedBy: { id: String(row.actor_id), name: String(row.actor_name) },
      source: row.source as Proof["source"],
      origin: row.origin === null ? null : readRaw(String(row.origin)),
      entries: int(row.entries),
      says: saysOf(row),
    };
  }

  /** The workspace's proofs, newest first. `unmatched`: those attached to no entry yet. */
  function proofs(unmatched = false): Proof[] {
    return sql
      .all(`${PROOFS} ORDER BY f.added_at DESC, f.rowid DESC LIMIT 500`)
      .map(toProof)
      .filter((proof) => !unmatched || proof.entries === 0);
  }

  function proof(id: string): Proof {
    const row = sql.all(`${PROOFS} AND f.id = ?`, id)[0];
    if (!row) throw notFound("The proof");
    return toProof(row);
  }

  function attach(record: Recorder, entryId: string, proofId: string): void {
    entryRow(entryId);
    const before = read("layer", entryId, ["proofIds", "proofMark"]) as Pick<
      LayerState,
      "proofIds" | "proofMark"
    >;
    if (before.proofIds.includes(proofId)) return;
    const after = { proofIds: [...before.proofIds, proofId], proofMark: null };
    applyLayer(entryId, after);
    record("layer", entryId, before, after);
  }

  /**
   * Keeps a proof whose bytes are already kept. The same bytes again are the same proof: nothing
   * is added, and it is only attached where it's asked to be.
   */
  function addProof(actor: Actor, input: NewProof): Changed<Proof> {
    const known = sql.all("SELECT * FROM ledger_proofs WHERE sha256 = ?", input.sha256)[0];
    const id = known ? String(known.id) : newId();
    const state: ProofState = {
      name: input.name,
      contentType: input.contentType,
      size: input.size,
      sha256: input.sha256,
      source: input.source,
      origin: input.origin,
      says: known ? saysOf(known) : null,
    };
    return change(
      actor,
      () => `Added the proof ${input.name}`,
      (record) => {
        if (!known)
          sql.run(
            `INSERT INTO ledger_proofs (id, name, content_type, size, sha256, added_at, actor_id, actor_name, source, origin)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            id,
            state.name,
            state.contentType,
            state.size,
            state.sha256,
            now(),
            actor.id,
            actor.name,
            state.source,
            state.origin ? JSON.stringify(state.origin) : null,
          );
        if (!known || known.removed === 1) {
          applyProof(id, state);
          record("proof", id, null, proofState(id));
        }
        if (input.entryId) attach(record, input.entryId, id);
        return proof(id);
      },
    );
  }

  /** The proof goes from the workspace and from every entry it was on. Its bytes stay until then purged. */
  function removeProof(actor: Actor, id: string): Changed<null> {
    const before = proofState(id);
    if (!before) throw notFound("The proof");
    return change(
      actor,
      () => `Removed the proof ${before.name}`,
      (record) => {
        for (const row of sql.all(
          "SELECT line_id FROM ledger_proof_links WHERE proof_id = ?",
          id,
        )) {
          const line = String(row.line_id);
          const was = read("layer", line, ["proofIds"]) as Pick<LayerState, "proofIds">;
          const left = { proofIds: was.proofIds.filter((p) => p !== id) };
          applyLayer(line, left);
          record("layer", line, was, left);
        }
        applyProof(id, null);
        record("proof", id, before, null);
        return null;
      },
    );
  }

  /** Notes what a proof says, or that nothing is known of it after all. */
  function describeProof(actor: Actor, id: string, says: ProofSays | null): Changed<Proof> {
    const before = proofState(id);
    if (!before) throw notFound("The proof");
    return change(
      actor,
      () => (says ? `Read the proof ${before.name}` : `Cleared what ${before.name} says`),
      (record) => {
        const after = { ...before, says };
        applyProof(id, after);
        record("proof", id, before, after);
        return proof(id);
      },
    );
  }

  /**
   * For each waiting proof that has been read, the entry it looks to be for: the same amount in
   * its currency, booked from a week before the day on it to two months after (an invoice is paid
   * later), with no proof yet and none refused. Where several fit, the one that names its
   * merchant. Only where that leaves one entry, and no other proof wants it.
   */
  function proofMatches(): ProofMatch[] {
    const waiting = proofs(true)
      .filter((p) => p.says)
      .slice(0, 200);
    const wanted = new Map<string, Proof[]>();
    const entryOf = new Map<string, string>();
    for (const waits of waiting) {
      const says = waits.says!;
      const day = says.issuedOn ?? waits.addedAt.slice(0, 10);
      const rows = sql.all(
        `SELECT l.id, y.search FROM ${ENTRIES}
         WHERE l.voided = 0 AND l.currency = ? AND l.amount_minor IN (?, ?)
           AND l.booked_on BETWEEN date(?, ?) AND date(?, ?)
           AND y.proof_mark IS NOT 'not_required' AND NOT ${PROVEN} AND NOT ${PAIRED}
         ORDER BY l.amount_minor, l.booked_on LIMIT 20`,
        says.currency,
        -says.amountMinor,
        says.amountMinor,
        day,
        says.issuedOn ? "-7 days" : "-60 days",
        day,
        says.issuedOn ? "+60 days" : "+7 days",
      );
      const words = squash(says.merchant)
        .split(/[^\p{L}\p{N}]+/u)
        .filter((word) => word.length > 2);
      const named = rows.filter((row) => words.some((word) => String(row.search).includes(word)));
      const found = rows.length === 1 ? rows : named.length === 1 ? named : [];
      if (!found.length) continue;
      const entry = String(found[0]!.id);
      entryOf.set(waits.id, entry);
      wanted.set(entry, [...(wanted.get(entry) ?? []), waits]);
    }
    const sure = waiting.filter((p) => wanted.get(entryOf.get(p.id) ?? "")?.length === 1);
    const found = entriesById(sure.map((p) => entryOf.get(p.id)!));
    return sure.map((p) => ({ proof: p, entry: found.get(entryOf.get(p.id)!)! }));
  }

  /** Puts each proof on its entry, as one change. */
  function matchProofs(
    actor: Actor,
    pairs: readonly (readonly [proof: string, entry: string])[],
  ): Changed<{ matched: number }> {
    for (const [proofId] of pairs) if (!proofState(proofId)) throw notFound("The proof");
    return change(
      actor,
      () => (pairs.length === 1 ? "Matched a receipt" : `Matched ${pairs.length} receipts`),
      (record) => {
        for (const [proofId, entryId] of pairs) attach(record, entryId, proofId);
        return { matched: pairs.length };
      },
    );
  }

  kinds.proof = {
    state: proofState,
    apply: (id, state) => applyProof(id, state as ProofState | null),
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

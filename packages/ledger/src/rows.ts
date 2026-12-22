import * as S from "effect/Schema";
import { readableItems } from "@otter/shared/schema";
import {
  accountKindSchema,
  categoryKindSchema,
  tabKindSchema,
  proofMarkSchema,
  entrySourceSchema,
  proofSchema,
  feedSchema,
  changeSchema,
  importFormatSchema,
  ruleSchema,
  pendingLineSchema,
} from "@otter/contracts/accounting";
// Individual amounts are safe integers, but a SQLite SUM can exceed that range.
const sum = S.Number.check(S.makeFilter(Number.isInteger));
const nullable = S.NullOr(S.String);
const raw = S.NullOr(S.fromJsonString(S.declare(S.is(S.Record(S.String, S.String)))));
const snapshot = S.NullOr(S.fromJsonString(S.declare(S.is(S.Json))));
const actor = { at: S.Int, actor_id: S.String, actor_name: S.String };
const named = { id: S.String, name: S.String, archived: S.Int };
const accountRow = S.Struct({
  ...named,
  kind: accountKindSchema,
  currency: S.String,
  institution: nullable,
  number: nullable,
  opening_minor: S.Int,
});
const balanceRow = S.Struct({
  ...accountRow.fields,
  total: S.NullOr(sum),
  entries: S.NullOr(S.Int),
  last: nullable,
});
const categoryRow = S.Struct({ ...named, kind: categoryKindSchema, parent_id: nullable });
const tabRow = S.Struct({ ...named, kind: tabKindSchema });
const tabTotalRow = S.Struct({
  tab: S.String,
  currency: S.String,
  balance: sum,
  entries: S.Int,
  last: S.String,
});
const idRow = S.Struct({ id: S.String });
const existsRow = S.Struct({ "1": S.Int });
const countRow = S.Struct({ n: S.Int });
const facts = {
  id: S.String,
  account_id: S.String,
  booked_on: S.String,
  amount_minor: S.Int,
  currency: S.String,
  description: S.String,
  counterparty: nullable,
};
const lineFields = {
  ...facts,
  counterparty_account: nullable,
  reference: nullable,
  source: entrySourceSchema,
};
const lineRow = S.Struct({ ...lineFields, voided: S.Int });
const layerRow = S.Struct({
  merchant: nullable,
  category_id: nullable,
  note: S.String,
  tags: S.fromJsonString(S.mutable(S.Array(S.String))),
  paired_with: nullable,
  rule_id: nullable,
  proof_mark: S.NullOr(proofMarkSchema),
  tab_id: nullable,
});
const entryRow = S.Struct({
  ...lineFields,
  ...layerRow.fields,
  seq: S.Int,
  value_on: nullable,
  import_id: nullable,
});
const detailRow = S.Struct({ ...entryRow.fields, raw, import_name: nullable });
const totalsRow = S.Struct({
  currency: S.String,
  count: S.Int,
  in_minor: sum,
  out_minor: sum,
  transfers: S.Int,
});
const splitRow = S.Struct({
  line_id: S.String,
  category_id: nullable,
  amount_minor: S.Int,
  note: S.String,
});
const linkRow = S.Struct({ line_id: S.String, proof_id: S.String });
const feedRow = S.Struct({
  id: S.String,
  account_id: S.String,
  bank_name: S.String,
  bank_country: S.String,
  status: feedSchema.fields.status,
  error: nullable,
  last_synced_at: S.NullOr(S.Int),
  valid_until: S.Int,
  history_from: nullable,
  pending: S.fromJsonString(readableItems(S.declare(S.is(pendingLineSchema)))),
  session: S.String,
  remote: S.String,
});
const stepRow = S.Struct({
  kind: changeSchema.fields.kind,
  target: S.String,
  before: snapshot,
  after: snapshot,
});
const changeRow = S.Struct({
  ...stepRow.fields,
  ...actor,
  seq: S.Int,
  batch: S.String,
  undoes: nullable,
});
const batchRow = S.Struct({
  ...actor,
  id: S.String,
  summary: S.String,
  changes: S.Int,
  undoes: nullable,
  undone: S.Int,
});
const summaryRow = S.Struct({ summary: S.String });
const fingerprintRow = S.Struct({ fingerprint: S.String, external_id: nullable });
const externalRow = S.Struct({ external_id: S.String });
const importedRow = S.Struct({ name: S.String, added: S.Int });
const statementRow = S.Struct({
  ...importedRow.fields,
  ...actor,
  id: S.String,
  account_id: S.String,
  format: importFormatSchema,
  duplicates: S.Int,
  voided: S.Int,
  batch: S.String,
});
const proofRow = S.Struct({
  id: S.String,
  name: S.String,
  content_type: S.String,
  size: S.Int,
  sha256: S.String,
  source: proofSchema.fields.source,
  origin: raw,
  amount_minor: S.NullOr(S.Int),
  currency: nullable,
  issued_on: nullable,
  merchant: nullable,
  removed: S.Int,
});
const proofDetailRow = S.Struct({
  ...proofRow.fields,
  added_at: S.Int,
  actor_id: S.String,
  actor_name: S.String,
  entries: S.Int,
});
const linkedRow = S.Struct({ line_id: S.String });
const candidateRow = S.Struct({ id: S.String, search: S.String });
const nameRow = S.Struct({ name: S.String });
const recurringRow = S.Struct({
  ...facts,
  merchant: nullable,
  category_id: nullable,
  transfer_to: nullable,
});
const decisionRow = S.Struct({
  match: S.fromJsonString(S.declare(S.is(ruleSchema.fields.match))),
  effect: S.fromJsonString(S.declare(S.is(ruleSchema.fields.set))),
});
const ruleRow = S.Struct({ ...decisionRow.fields, id: S.String });
const pairRow = S.Struct({ out_id: S.String, in_id: S.String });
export const account = S.decodeUnknownSync(S.Array(accountRow));
export const balance = S.decodeUnknownSync(S.Array(balanceRow));
export type Balance = typeof balanceRow.Type;
export const category = S.decodeUnknownSync(S.Array(categoryRow));
export const tab = S.decodeUnknownSync(S.Array(tabRow));
export const tabTotal = S.decodeUnknownSync(S.Array(tabTotalRow));
export const id = S.decodeUnknownSync(S.Array(idRow));
export const exists = S.decodeUnknownSync(S.Array(existsRow));
export const count = S.decodeUnknownSync(S.Array(countRow));
export const line = S.decodeUnknownSync(S.Array(lineRow));
export type Line = typeof lineRow.Type;
export const layer = S.decodeUnknownSync(S.Array(layerRow));
export const entry = S.decodeUnknownSync(S.Array(entryRow));
export type Entry = typeof entryRow.Type;
export const detail = S.decodeUnknownSync(S.Array(detailRow));
export type Detail = typeof detailRow.Type;
export const totals = S.decodeUnknownSync(S.Array(totalsRow));
export const split = S.decodeUnknownSync(S.Array(splitRow));
export const link = S.decodeUnknownSync(S.Array(linkRow));
export const feed = S.decodeUnknownSync(S.Array(feedRow));
export type Feed = typeof feedRow.Type;
export const step = S.decodeUnknownSync(S.Array(stepRow));
export type Step = typeof stepRow.Type;
export const change = S.decodeUnknownSync(S.Array(changeRow));
export type Change = typeof changeRow.Type;
export const batch = S.decodeUnknownSync(S.Array(batchRow));
export const summary = S.decodeUnknownSync(S.Array(summaryRow));
export const fingerprint = S.decodeUnknownSync(S.Array(fingerprintRow));
export const external = S.decodeUnknownSync(S.Array(externalRow));
export const imported = S.decodeUnknownSync(S.Array(importedRow));
export const statement = S.decodeUnknownSync(S.Array(statementRow));
export type Statement = typeof statementRow.Type;
export const proof = S.decodeUnknownSync(S.Array(proofRow));
export type Proof = typeof proofRow.Type;
export const proofDetail = S.decodeUnknownSync(S.Array(proofDetailRow));
export type ProofDetail = typeof proofDetailRow.Type;
export const linked = S.decodeUnknownSync(S.Array(linkedRow));
export const candidate = S.decodeUnknownSync(S.Array(candidateRow));
export const name = S.decodeUnknownSync(S.Array(nameRow));
export const recurring = S.decodeUnknownSync(S.Array(recurringRow));
export const decision = S.decodeUnknownSync(readableItems(decisionRow));
export type Decision = typeof decisionRow.Type;
export const rule = S.decodeUnknownSync(readableItems(ruleRow));
export const pair = S.decodeUnknownSync(S.Array(pairRow));

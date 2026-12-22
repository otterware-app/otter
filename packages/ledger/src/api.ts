/**
 * A workspace's API over its ledger, apart from any server: the Accounting server's Durable
 * Object answers with it, and so does core's made-up Accounting. Who is asking, and as what,
 * is the caller's to have checked.
 */

import {
  amendEntrySchema,
  annotateSchema,
  counterpartSchema,
  createAccountSchema,
  createCategorySchema,
  createEntrySchema,
  createProofSchema,
  createTabSchema,
  describeProofSchema,
  forecastQuerySchema,
  createRuleSchema,
  entryFilterSchema,
  entryQuerySchema,
  exportFormatSchema,
  importPreviewRequestSchema,
  importRequestSchema,
  matchProofsSchema,
  setRecurringSchema,
  updateTabSchema,
  pairTransfersSchema,
  ruleMatchSchema,
  undoSchema,
  updateAccountSchema,
  updateCategorySchema,
  type Actor,
  type ApiError,
  type Workspace,
  type WorkspaceRole,
} from "@otter/contracts/accounting";
import * as S from "effect/Schema";
import { requestBody } from "./validation.ts";
import * as G from "effect/SchemaGetter";

import type { Ledger } from "./ledger.ts";
import { LedgerError, type Changed } from "./store.ts";

export type LedgerRequest = {
  method: string;
  /** The path under the workspace: `["entries", "<id>"]`. */
  path: readonly string[];
  query: URLSearchParams;
  body: unknown;
  actor: Actor;
  role: WorkspaceRole;
  workspace: Pick<Workspace, "name" | "kind" | "currency">;
};

export type LedgerFile = { name: string; type: string; text: string };
export type LedgerResponse = { status: number; body: unknown } | { status: 200; file: LedgerFile };

const ok = (data: unknown) => ({ status: 200, body: { data } });
const changed = ({ data, batch }: Changed<unknown>, status = 200) => ({
  status,
  body: { data, batch },
});
const fail = (status: number, code: string, message: string) => ({
  status,
  body: { error: { code, message } } satisfies ApiError,
});

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "accounting";

const noSuchRoute = () => fail(404, "not_found", "No such route.");

type Call = Pick<LedgerRequest, "actor" | "body" | "workspace"> & {
  ledger: Ledger;
  query: Record<string, string>;
};
type Answer = (call: Call, id: string) => LedgerResponse;

const only =
  (name: string, answer: Answer): Answer =>
  (call, id) =>
    id === name ? answer(call, id) : noSuchRoute();

const integer = S.Unknown.pipe(
  S.decodeTo(S.Int, { decode: G.Number(), encode: G.passthroughSubtype() }),
);
const historyLimit = requestBody(
  integer.check(S.isGreaterThanOrEqualTo(1), S.isLessThanOrEqualTo(200)),
);
const changesLimit = requestBody(
  integer.check(S.isGreaterThanOrEqualTo(1), S.isLessThanOrEqualTo(1000)),
);
const since = requestBody(integer.check(S.isGreaterThanOrEqualTo(0)));
const readAmendEntry = requestBody(amendEntrySchema);
const readAnnotate = requestBody(annotateSchema);
const readCounterpart = requestBody(counterpartSchema);
const readCreateAccount = requestBody(createAccountSchema);
const readCreateCategory = requestBody(createCategorySchema);
const readCreateEntry = requestBody(createEntrySchema);
const readCreateProof = requestBody(createProofSchema);
const readCreateRule = requestBody(createRuleSchema);
const readCreateTab = requestBody(createTabSchema);
const readDescribeProof = requestBody(describeProofSchema);
const readEntryFilter = requestBody(entryFilterSchema);
const readEntryQuery = requestBody(entryQuerySchema);
const readExportFormat = requestBody(exportFormatSchema);
const readForecastQuery = requestBody(forecastQuerySchema);
const readImportPreviewRequest = requestBody(importPreviewRequestSchema);
const readImportRequest = requestBody(importRequestSchema);
const readMatchProofs = requestBody(matchProofsSchema);
const readPairTransfers = requestBody(pairTransfersSchema);
const readRuleMatch = requestBody(ruleMatchSchema);
const readSetRecurring = requestBody(setRecurringSchema);
const readUndo = requestBody(undoSchema);
const readUpdateAccount = requestBody(updateAccountSchema);
const readUpdateCategory = requestBody(updateCategorySchema);
const readUpdateTab = requestBody(updateTabSchema);

const routes: Record<string, Answer> = {
  "GET overview": ({ ledger }) => ok(ledger.overview()),

  "GET accounts": ({ ledger }) => ok(ledger.accounts()),
  "POST accounts": ({ ledger, actor, body }) =>
    changed(ledger.createAccount(actor, readCreateAccount(body)), 201),
  "PATCH accounts/:id": ({ ledger, actor, body }, id) =>
    changed(ledger.updateAccount(actor, id, readUpdateAccount(body))),

  "GET categories": ({ ledger }) => ok(ledger.categories()),
  "POST categories": ({ ledger, actor, body }) =>
    changed(ledger.createCategory(actor, readCreateCategory(body)), 201),
  "PATCH categories/:id": ({ ledger, actor, body }, id) =>
    changed(ledger.updateCategory(actor, id, readUpdateCategory(body))),

  "GET tabs": ({ ledger }) => ok(ledger.tabs()),
  "POST tabs": ({ ledger, actor, body }) =>
    changed(ledger.createTab(actor, readCreateTab(body)), 201),
  "PATCH tabs/:id": ({ ledger, actor, body }, id) =>
    changed(ledger.updateTab(actor, id, readUpdateTab(body))),

  "GET entries": ({ ledger, query }) => ({
    status: 200,
    body: ledger.entries(readEntryQuery(query)),
  }),
  "POST entries": ({ ledger, actor, body }) =>
    changed(ledger.createEntry(actor, readCreateEntry(body)), 201),
  "PATCH entries": ({ ledger, actor, body }) => changed(ledger.annotate(actor, readAnnotate(body))),
  "GET entries/:id": ({ ledger }, id) => ok(ledger.entry(id)),
  "PATCH entries/:id": ({ ledger, actor, body }, id) =>
    changed(ledger.amendEntry(actor, id, readAmendEntry(body))),
  "DELETE entries/:id": ({ ledger, actor }, id) => changed(ledger.removeEntry(actor, id)),

  "GET imports": ({ ledger }) => ok(ledger.imports()),
  "POST imports": ({ ledger, actor, body }) => {
    const done = ledger.importLines(actor, readImportRequest(body));
    return changed(done, done.batch ? 201 : 200);
  },
  "POST imports/:id": only("preview", ({ ledger, body }) => {
    const { accountId, lines } = readImportPreviewRequest(body);
    return ok(ledger.previewImport(accountId, lines));
  }),

  "GET history": ({ ledger, query }) => ok(ledger.history(historyLimit(query.limit ?? 50))),
  "GET changes": ({ ledger, query }) =>
    ok(ledger.changes(since(query.since ?? 0), changesLimit(query.limit ?? 500))),

  "GET proofs": ({ ledger, query }) => ok(ledger.proofs(query.unmatched === "1")),
  "POST proofs": ({ ledger, actor, body }) =>
    changed(ledger.addProof(actor, readCreateProof(body)), 201),
  "GET proofs/:id": ({ ledger }, id) => ok(ledger.proof(id)),
  "PATCH proofs/:id": ({ ledger, actor, body }, id) =>
    changed(ledger.describeProof(actor, id, readDescribeProof(body).says)),
  "DELETE proofs/:id": ({ ledger, actor }, id) => changed(ledger.removeProof(actor, id)),
  "GET proof-matches": ({ ledger }) => ok(ledger.proofMatches()),
  "POST proof-matches": ({ ledger, actor, body }) =>
    changed(ledger.matchProofs(actor, readMatchProofs(body).pairs)),

  "GET rules": ({ ledger }) => ok(ledger.rules()),
  "POST rules": ({ ledger, actor, body }) =>
    changed(ledger.createRule(actor, readCreateRule(body)), 201),
  "POST rules/:id": only("preview", ({ ledger, body }) =>
    ok(ledger.previewRule(readRuleMatch(body))),
  ),
  "DELETE rules/:id": ({ ledger, actor }, id) => changed(ledger.removeRule(actor, id)),

  "GET forecast": ({ ledger, query }) => ok(ledger.forecast(readForecastQuery(query).days)),
  "PATCH recurring/:id": ({ ledger, actor, body }, id) =>
    changed(ledger.setRecurring(actor, id, readSetRecurring(body).off)),

  "GET transfers": ({ ledger }) => ok(ledger.suggestedTransfers()),
  "POST transfers": ({ ledger, actor, body }) =>
    changed(ledger.pairTransfers(actor, readPairTransfers(body).pairs)),
  "POST transfers/:id": only("counterpart", ({ ledger, actor, body }) => {
    const { entryId, accountId } = readCounterpart(body);
    return changed(ledger.addCounterpart(actor, entryId, accountId), 201);
  }),
  "DELETE transfers/:id": ({ ledger, actor }, id) => changed(ledger.unpairTransfer(actor, id)),

  "POST undo": ({ ledger, actor, body }) => changed(ledger.undo(actor, readUndo(body).batch)),
  "GET export": (call) => ({ status: 200, file: exportFile(call) }),
};

function exportFile({ ledger, query, workspace }: Call): LedgerFile {
  const name = slug(workspace.name);
  if (readExportFormat(query.format ?? "csv") === "json")
    return {
      name: `${name}.json`,
      type: "application/json",
      text: JSON.stringify(ledger.exportAll(workspace), null, 2),
    };
  return {
    name: `${name}.csv`,
    type: "text/csv; charset=utf-8",
    text: ledger.exportCsv(readEntryFilter(query)),
  };
}

function route(ledger: Ledger, request: LedgerRequest): LedgerResponse {
  const { method, actor, body, workspace } = request;
  const [resource, id, ...rest] = request.path;
  if (rest.length) return noSuchRoute();
  if (method !== "GET" && request.role === "viewer")
    return fail(403, "forbidden", "You can view this workspace, not change it.");
  ledger.seed(workspace.kind);

  const answer = routes[`${method} ${resource}${id ? "/:id" : ""}`] ?? noSuchRoute;
  const query = Object.fromEntries(request.query);
  return answer({ ledger, actor, body, query, workspace }, id ?? "");
}

export function handleLedgerRequest(ledger: Ledger, request: LedgerRequest): LedgerResponse {
  try {
    return route(ledger, request);
  } catch (error) {
    if (error instanceof LedgerError) return fail(error.status, error.code, error.message);
    throw error;
  }
}

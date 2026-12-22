/**
 * A workspace's API over its ledger, apart from any server: the Accounting server's Durable
 * Object answers with it, and so does core's made-up Accounting. Who is asking, and as what,
 * is the caller's to have checked.
 */

import * as Effect from "effect/Effect";
import type { LedgerResult, QueryEffect } from "./sql.ts";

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
const created = (done: Changed<unknown>) => changed(done, 201);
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
type Answer = (call: Call, id: string) => QueryEffect<LedgerResponse>;

const only =
  (name: string, answer: Answer): Answer =>
  (call, id) =>
    id === name ? answer(call, id) : Effect.succeed(noSuchRoute());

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
  "GET overview": ({ ledger }) => Effect.map(ledger.overview(), ok),

  "GET accounts": ({ ledger }) => Effect.map(ledger.accounts(), ok),
  "POST accounts": ({ ledger, actor, body }) =>
    Effect.map(ledger.createAccount(actor, readCreateAccount(body)), created),
  "PATCH accounts/:id": ({ ledger, actor, body }, id) =>
    Effect.map(ledger.updateAccount(actor, id, readUpdateAccount(body)), changed),

  "GET categories": ({ ledger }) => Effect.map(ledger.categories(), ok),
  "POST categories": ({ ledger, actor, body }) =>
    Effect.map(ledger.createCategory(actor, readCreateCategory(body)), created),
  "PATCH categories/:id": ({ ledger, actor, body }, id) =>
    Effect.map(ledger.updateCategory(actor, id, readUpdateCategory(body)), changed),

  "GET tabs": ({ ledger }) => Effect.map(ledger.tabs(), ok),
  "POST tabs": ({ ledger, actor, body }) =>
    Effect.map(ledger.createTab(actor, readCreateTab(body)), created),
  "PATCH tabs/:id": ({ ledger, actor, body }, id) =>
    Effect.map(ledger.updateTab(actor, id, readUpdateTab(body)), changed),

  "GET entries": ({ ledger, query }) =>
    Effect.gen(function* () {
      return {
        status: 200,
        body: yield* ledger.entries(readEntryQuery(query)),
      };
    }),
  "POST entries": ({ ledger, actor, body }) =>
    Effect.map(ledger.createEntry(actor, readCreateEntry(body)), created),
  "PATCH entries": ({ ledger, actor, body }) =>
    Effect.map(ledger.annotate(actor, readAnnotate(body)), changed),
  "GET entries/:id": ({ ledger }, id) => Effect.map(ledger.entry(id), ok),
  "PATCH entries/:id": ({ ledger, actor, body }, id) =>
    Effect.map(ledger.amendEntry(actor, id, readAmendEntry(body)), changed),
  "DELETE entries/:id": ({ ledger, actor }, id) =>
    Effect.map(ledger.removeEntry(actor, id), changed),

  "GET imports": ({ ledger }) => Effect.map(ledger.imports(), ok),
  "POST imports": ({ ledger, actor, body }) =>
    Effect.gen(function* () {
      const done = yield* ledger.importLines(actor, readImportRequest(body));
      return changed(done, done.batch ? 201 : 200);
    }),
  "POST imports/:id": only("preview", ({ ledger, body }) =>
    Effect.gen(function* () {
      const { accountId, lines } = readImportPreviewRequest(body);
      return ok(yield* ledger.previewImport(accountId, lines));
    }),
  ),

  "GET history": ({ ledger, query }) =>
    Effect.map(ledger.history(historyLimit(query.limit ?? 50)), ok),
  "GET changes": ({ ledger, query }) =>
    Effect.map(ledger.changes(since(query.since ?? 0), changesLimit(query.limit ?? 500)), ok),

  "GET proofs": ({ ledger, query }) => Effect.map(ledger.proofs(query.unmatched === "1"), ok),
  "POST proofs": ({ ledger, actor, body }) =>
    Effect.map(ledger.addProof(actor, readCreateProof(body)), created),
  "GET proofs/:id": ({ ledger }, id) => Effect.map(ledger.proof(id), ok),
  "PATCH proofs/:id": ({ ledger, actor, body }, id) =>
    Effect.map(ledger.describeProof(actor, id, readDescribeProof(body).says), changed),
  "DELETE proofs/:id": ({ ledger, actor }, id) =>
    Effect.map(ledger.removeProof(actor, id), changed),
  "GET proof-matches": ({ ledger }) => Effect.map(ledger.proofMatches(), ok),
  "POST proof-matches": ({ ledger, actor, body }) =>
    Effect.map(ledger.matchProofs(actor, readMatchProofs(body).pairs), changed),

  "GET rules": ({ ledger }) => Effect.map(ledger.rules(), ok),
  "POST rules": ({ ledger, actor, body }) =>
    Effect.map(ledger.createRule(actor, readCreateRule(body)), created),
  "POST rules/:id": only("preview", ({ ledger, body }) =>
    Effect.map(ledger.previewRule(readRuleMatch(body)), ok),
  ),
  "DELETE rules/:id": ({ ledger, actor }, id) => Effect.map(ledger.removeRule(actor, id), changed),

  "GET forecast": ({ ledger, query }) =>
    Effect.map(ledger.forecast(readForecastQuery(query).days), ok),
  "PATCH recurring/:id": ({ ledger, actor, body }, id) =>
    Effect.map(ledger.setRecurring(actor, id, readSetRecurring(body).off), changed),

  "GET transfers": ({ ledger }) => Effect.map(ledger.suggestedTransfers(), ok),
  "POST transfers": ({ ledger, actor, body }) =>
    Effect.map(ledger.pairTransfers(actor, readPairTransfers(body).pairs), changed),
  "POST transfers/:id": only("counterpart", ({ ledger, actor, body }) =>
    Effect.gen(function* () {
      const { entryId, accountId } = readCounterpart(body);
      return changed(yield* ledger.addCounterpart(actor, entryId, accountId), 201);
    }),
  ),
  "DELETE transfers/:id": ({ ledger, actor }, id) =>
    Effect.map(ledger.unpairTransfer(actor, id), changed),

  "POST undo": ({ ledger, actor, body }) =>
    Effect.map(ledger.undo(actor, readUndo(body).batch), changed),
  "GET export": (call) =>
    Effect.gen(function* () {
      return { status: 200 as const, file: yield* exportFile(call) };
    }),
};

const exportFile = Effect.fnUntraced(function* ({
  ledger,
  query,
  workspace,
}: Call): LedgerResult<LedgerFile> {
  const name = slug(workspace.name);
  if (readExportFormat(query.format ?? "csv") === "json")
    return {
      name: `${name}.json`,
      type: "application/json",
      text: JSON.stringify(yield* ledger.exportAll(workspace), null, 2),
    };
  return {
    name: `${name}.csv`,
    type: "text/csv; charset=utf-8",
    text: yield* ledger.exportCsv(readEntryFilter(query)),
  };
});

const route = Effect.fnUntraced(function* (
  ledger: Ledger,
  request: LedgerRequest,
): LedgerResult<LedgerResponse> {
  const { method, actor, body, workspace } = request;
  const [resource, id, ...rest] = request.path;
  if (rest.length) return noSuchRoute();
  if (method !== "GET" && request.role === "viewer")
    return fail(403, "forbidden", "You can view this workspace, not change it.");
  yield* ledger.seed(workspace.kind);

  const answer =
    routes[`${method} ${resource}${id ? "/:id" : ""}`] ?? (() => Effect.succeed(noSuchRoute()));
  const query = Object.fromEntries(request.query);
  return yield* answer({ ledger, actor, body, query, workspace }, id ?? "");
});

export function handleLedgerRequest(ledger: Ledger, request: LedgerRequest) {
  return route(ledger, request).pipe(
    Effect.catchDefect((error) =>
      error instanceof LedgerError ? Effect.fail(error) : Effect.die(error),
    ),
    Effect.catchTag("LedgerError", (error) =>
      Effect.succeed(fail(error.status, error.code, error.message)),
    ),
  );
}

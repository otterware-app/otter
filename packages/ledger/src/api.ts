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
import { z } from "zod";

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

const routes: Record<string, Answer> = {
  "GET overview": ({ ledger }) => ok(ledger.overview()),

  "GET accounts": ({ ledger }) => ok(ledger.accounts()),
  "POST accounts": ({ ledger, actor, body }) =>
    changed(ledger.createAccount(actor, createAccountSchema.parse(body)), 201),
  "PATCH accounts/:id": ({ ledger, actor, body }, id) =>
    changed(ledger.updateAccount(actor, id, updateAccountSchema.parse(body))),

  "GET categories": ({ ledger }) => ok(ledger.categories()),
  "POST categories": ({ ledger, actor, body }) =>
    changed(ledger.createCategory(actor, createCategorySchema.parse(body)), 201),
  "PATCH categories/:id": ({ ledger, actor, body }, id) =>
    changed(ledger.updateCategory(actor, id, updateCategorySchema.parse(body))),

  "GET tabs": ({ ledger }) => ok(ledger.tabs()),
  "POST tabs": ({ ledger, actor, body }) =>
    changed(ledger.createTab(actor, createTabSchema.parse(body)), 201),
  "PATCH tabs/:id": ({ ledger, actor, body }, id) =>
    changed(ledger.updateTab(actor, id, updateTabSchema.parse(body))),

  "GET entries": ({ ledger, query }) => ({
    status: 200,
    body: ledger.entries(entryQuerySchema.parse(query)),
  }),
  "POST entries": ({ ledger, actor, body }) =>
    changed(ledger.createEntry(actor, createEntrySchema.parse(body)), 201),
  "PATCH entries": ({ ledger, actor, body }) =>
    changed(ledger.annotate(actor, annotateSchema.parse(body))),
  "GET entries/:id": ({ ledger }, id) => ok(ledger.entry(id)),
  "PATCH entries/:id": ({ ledger, actor, body }, id) =>
    changed(ledger.amendEntry(actor, id, amendEntrySchema.parse(body))),
  "DELETE entries/:id": ({ ledger, actor }, id) => changed(ledger.removeEntry(actor, id)),

  "GET imports": ({ ledger }) => ok(ledger.imports()),
  "POST imports": ({ ledger, actor, body }) => {
    const done = ledger.importLines(actor, importRequestSchema.parse(body));
    return changed(done, done.batch ? 201 : 200);
  },
  "POST imports/:id": only("preview", ({ ledger, body }) => {
    const { accountId, lines } = importPreviewRequestSchema.parse(body);
    return ok(ledger.previewImport(accountId, lines));
  }),

  "GET history": ({ ledger, query }) =>
    ok(ledger.history(z.coerce.number().int().min(1).max(200).default(50).parse(query.limit))),
  "GET changes": ({ ledger, query }) =>
    ok(
      ledger.changes(
        z.coerce.number().int().min(0).default(0).parse(query.since),
        z.coerce.number().int().min(1).max(1000).default(500).parse(query.limit),
      ),
    ),

  "GET proofs": ({ ledger, query }) => ok(ledger.proofs(query.unmatched === "1")),
  "POST proofs": ({ ledger, actor, body }) =>
    changed(ledger.addProof(actor, createProofSchema.parse(body)), 201),
  "GET proofs/:id": ({ ledger }, id) => ok(ledger.proof(id)),
  "PATCH proofs/:id": ({ ledger, actor, body }, id) =>
    changed(ledger.describeProof(actor, id, describeProofSchema.parse(body).says)),
  "DELETE proofs/:id": ({ ledger, actor }, id) => changed(ledger.removeProof(actor, id)),
  "GET proof-matches": ({ ledger }) => ok(ledger.proofMatches()),
  "POST proof-matches": ({ ledger, actor, body }) =>
    changed(ledger.matchProofs(actor, matchProofsSchema.parse(body).pairs)),

  "GET rules": ({ ledger }) => ok(ledger.rules()),
  "POST rules": ({ ledger, actor, body }) =>
    changed(ledger.createRule(actor, createRuleSchema.parse(body)), 201),
  "POST rules/:id": only("preview", ({ ledger, body }) =>
    ok(ledger.previewRule(ruleMatchSchema.parse(body))),
  ),
  "DELETE rules/:id": ({ ledger, actor }, id) => changed(ledger.removeRule(actor, id)),

  "GET forecast": ({ ledger, query }) => ok(ledger.forecast(forecastQuerySchema.parse(query).days)),
  "PATCH recurring/:id": ({ ledger, actor, body }, id) =>
    changed(ledger.setRecurring(actor, id, setRecurringSchema.parse(body).off)),

  "GET transfers": ({ ledger }) => ok(ledger.suggestedTransfers()),
  "POST transfers": ({ ledger, actor, body }) =>
    changed(ledger.pairTransfers(actor, pairTransfersSchema.parse(body).pairs)),
  "POST transfers/:id": only("counterpart", ({ ledger, actor, body }) => {
    const { entryId, accountId } = counterpartSchema.parse(body);
    return changed(ledger.addCounterpart(actor, entryId, accountId), 201);
  }),
  "DELETE transfers/:id": ({ ledger, actor }, id) => changed(ledger.unpairTransfer(actor, id)),

  "POST undo": ({ ledger, actor, body }) =>
    changed(ledger.undo(actor, undoSchema.parse(body).batch)),
  "GET export": (call) => ({ status: 200, file: exportFile(call) }),
};

function exportFile({ ledger, query, workspace }: Call): LedgerFile {
  const name = slug(workspace.name);
  if (exportFormatSchema.parse(query.format ?? "csv") === "json")
    return {
      name: `${name}.json`,
      type: "application/json",
      text: JSON.stringify(ledger.exportAll(workspace), null, 2),
    };
  return {
    name: `${name}.csv`,
    type: "text/csv; charset=utf-8",
    text: ledger.exportCsv(entryFilterSchema.partial().parse(query)),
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
    if (error instanceof z.ZodError) {
      const issue = error.issues[0];
      return fail(
        400,
        "invalid",
        issue ? `${issue.path.join(".") || "The request"}: ${issue.message}` : "Invalid request.",
      );
    }
    throw error;
  }
}

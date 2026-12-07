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

import { LedgerError, type Changed, type Ledger } from "./ledger.ts";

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

function route(ledger: Ledger, request: LedgerRequest): LedgerResponse {
  const { method, actor, body } = request;
  const [resource, id, ...rest] = request.path;
  const query = Object.fromEntries(request.query);
  if (rest.length) return fail(404, "not_found", "No such route.");
  const at = `${method} ${resource}${id ? "/:id" : ""}`;
  if (method !== "GET" && request.role === "viewer")
    return fail(403, "forbidden", "You can view this workspace, not change it.");
  ledger.seed(request.workspace.kind);

  switch (at) {
    case "GET overview":
      return ok(ledger.overview());
    case "GET accounts":
      return ok(ledger.accounts());
    case "POST accounts":
      return changed(ledger.createAccount(actor, createAccountSchema.parse(body)), 201);
    case "PATCH accounts/:id":
      return changed(ledger.updateAccount(actor, id!, updateAccountSchema.parse(body)));
    case "GET categories":
      return ok(ledger.categories());
    case "POST categories":
      return changed(ledger.createCategory(actor, createCategorySchema.parse(body)), 201);
    case "PATCH categories/:id":
      return changed(ledger.updateCategory(actor, id!, updateCategorySchema.parse(body)));
    case "GET tabs":
      return ok(ledger.tabs());
    case "POST tabs":
      return changed(ledger.createTab(actor, createTabSchema.parse(body)), 201);
    case "PATCH tabs/:id":
      return changed(ledger.updateTab(actor, id!, updateTabSchema.parse(body)));
    case "GET entries":
      return { status: 200, body: ledger.entries(entryQuerySchema.parse(query)) };
    case "POST entries":
      return changed(ledger.createEntry(actor, createEntrySchema.parse(body)), 201);
    case "PATCH entries":
      return changed(ledger.annotate(actor, annotateSchema.parse(body)));
    case "GET entries/:id":
      return ok(ledger.entry(id!));
    case "PATCH entries/:id":
      return changed(ledger.amendEntry(actor, id!, amendEntrySchema.parse(body)));
    case "DELETE entries/:id":
      return changed(ledger.removeEntry(actor, id!));
    case "GET imports":
      return ok(ledger.imports());
    case "POST imports": {
      const done = ledger.importLines(actor, importRequestSchema.parse(body));
      return changed(done, done.batch ? 201 : 200);
    }
    case "POST imports/:id": {
      if (id !== "preview") break;
      const { accountId, lines } = importPreviewRequestSchema.parse(body);
      return ok(ledger.previewImport(accountId, lines));
    }
    case "GET history":
      return ok(
        ledger.history(z.coerce.number().int().min(1).max(200).default(50).parse(query.limit)),
      );
    case "GET changes":
      return ok(
        ledger.changes(
          z.coerce.number().int().min(0).default(0).parse(query.since),
          z.coerce.number().int().min(1).max(1000).default(500).parse(query.limit),
        ),
      );
    case "GET proofs":
      return ok(ledger.proofs(query.unmatched === "1"));
    case "POST proofs":
      return changed(ledger.addProof(actor, createProofSchema.parse(body)), 201);
    case "GET proofs/:id":
      return ok(ledger.proof(id!));
    case "PATCH proofs/:id":
      return changed(ledger.describeProof(actor, id!, describeProofSchema.parse(body).says));
    case "DELETE proofs/:id":
      return changed(ledger.removeProof(actor, id!));
    case "GET proof-matches":
      return ok(ledger.proofMatches());
    case "POST proof-matches":
      return changed(ledger.matchProofs(actor, matchProofsSchema.parse(body).pairs));
    case "GET rules":
      return ok(ledger.rules());
    case "POST rules":
      return changed(ledger.createRule(actor, createRuleSchema.parse(body)), 201);
    case "POST rules/:id":
      if (id !== "preview") break;
      return ok(ledger.previewRule(ruleMatchSchema.parse(body)));
    case "DELETE rules/:id":
      return changed(ledger.removeRule(actor, id!));
    case "GET forecast":
      return ok(ledger.forecast(forecastQuerySchema.parse(query).days));
    case "PATCH recurring/:id":
      return changed(ledger.setRecurring(actor, id!, setRecurringSchema.parse(body).off));
    case "GET transfers":
      return ok(ledger.suggestedTransfers());
    case "POST transfers":
      return changed(ledger.pairTransfers(actor, pairTransfersSchema.parse(body).pairs));
    case "POST transfers/:id": {
      if (id !== "counterpart") break;
      const { entryId, accountId } = counterpartSchema.parse(body);
      return changed(ledger.addCounterpart(actor, entryId, accountId), 201);
    }
    case "DELETE transfers/:id":
      return changed(ledger.unpairTransfer(actor, id!));
    case "POST undo":
      return changed(ledger.undo(actor, undoSchema.parse(body).batch));
    case "GET export": {
      const name = slug(request.workspace.name);
      if (exportFormatSchema.parse(query.format ?? "csv") === "json")
        return {
          status: 200,
          file: {
            name: `${name}.json`,
            type: "application/json",
            text: JSON.stringify(ledger.exportAll(request.workspace), null, 2),
          },
        };
      return {
        status: 200,
        file: {
          name: `${name}.csv`,
          type: "text/csv; charset=utf-8",
          text: ledger.exportCsv(entryFilterSchema.partial().parse(query)),
        },
      };
    }
  }
  return fail(404, "not_found", "No such route.");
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

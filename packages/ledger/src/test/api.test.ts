import * as Effect from "effect/Effect";
import { memoryLedger } from "./sqlite.ts";
import { expect, it } from "vite-plus/test";
import type { WorkspaceRole } from "@otter/contracts/accounting";

import { handleLedgerRequest } from "../api.ts";
import type { Ledger } from "../ledger.ts";

function recordingLedger() {
  const calls: string[] = [];
  const ledger = new Proxy({} as Ledger, {
    get: (_, name: string) => () => {
      calls.push(name);
      return Effect.succeed({ data: name, batch: name === "importLines" ? null : "batch" });
    },
  });
  return { ledger, calls };
}

function ask(
  method: string,
  path: string,
  {
    body,
    role = "owner",
    query = "",
  }: { body?: unknown; role?: WorkspaceRole; query?: string } = {},
) {
  const { ledger, calls } = recordingLedger();
  const response = memoryLedger().run(
    handleLedgerRequest(ledger, {
      method,
      path: path.split("/"),
      query: new URLSearchParams(query),
      body,
      role,
      actor: { id: "robin", name: "Robin" },
      workspace: { name: "Home & Co", kind: "personal", currency: "EUR" },
    }),
  );
  return { response, calls };
}

it.each([
  ["GET", "overview", "overview"],
  ["GET", "accounts", "accounts"],
  ["GET", "categories", "categories"],
  ["GET", "tabs", "tabs"],
  ["GET", "entries", "entries"],
  ["GET", "entries/", "entries"],
  ["GET", "entries/preview", "entry"],
  ["DELETE", "entries/1", "removeEntry"],
  ["GET", "imports", "imports"],
  ["GET", "history", "history"],
  ["GET", "changes", "changes"],
  ["GET", "proofs", "proofs"],
  ["GET", "proofs/1", "proof"],
  ["DELETE", "proofs/1", "removeProof"],
  ["GET", "proof-matches", "proofMatches"],
  ["GET", "rules", "rules"],
  ["DELETE", "rules/preview", "removeRule"],
  ["GET", "forecast", "forecast"],
  ["GET", "transfers", "suggestedTransfers"],
  ["DELETE", "transfers/counterpart", "unpairTransfer"],
  ["GET", "export", "exportCsv"],
])("%s %s asks the ledger for %s", (method, path, call) => {
  const { response, calls } = ask(method, path);
  expect(response.status).toBe(200);
  expect(calls).toEqual(["seed", call]);
});

it.each([
  ["POST", "accounts"],
  ["PATCH", "accounts/1"],
  ["POST", "categories"],
  ["PATCH", "categories/1"],
  ["POST", "tabs"],
  ["PATCH", "tabs/1"],
  ["POST", "entries"],
  ["PATCH", "entries"],
  ["PATCH", "entries/1"],
  ["POST", "imports"],
  ["POST", "imports/preview"],
  ["POST", "proofs"],
  ["PATCH", "proofs/1"],
  ["POST", "proof-matches"],
  ["POST", "rules"],
  ["POST", "rules/preview"],
  ["PATCH", "recurring/1"],
  ["POST", "transfers"],
  ["POST", "transfers/counterpart"],
  ["POST", "undo"],
])("%s %s refuses a body it can't read, before changing anything", (method, path) => {
  const { response, calls } = ask(method, path);
  expect(response).toMatchObject({ status: 400, body: { error: { code: "invalid" } } });
  expect(calls).toEqual(["seed"]);
});

it.each([
  ["GET", "nope"],
  ["GET", ""],
  ["GET", "overview/1"],
  ["GET", "rules/preview"],
  ["GET", "toString"],
  ["POST", "imports/other"],
  ["POST", "rules/other"],
  ["POST", "transfers/other"],
  ["POST", "overview"],
  ["PUT", "entries/1"],
  ["DELETE", "accounts/1"],
  ["HEAD", "entries"],
])("%s %s is no route, on a ledger already seeded", (method, path) => {
  const { response, calls } = ask(method, path);
  expect(response).toEqual({
    status: 404,
    body: { error: { code: "not_found", message: "No such route." } },
  });
  expect(calls).toEqual(["seed"]);
});

it("answers a path that is too long before it looks at the role, and leaves the ledger alone", () => {
  const { response, calls } = ask("POST", "entries/1/lines", { role: "viewer" });
  expect(response.status).toBe(404);
  expect(calls).toEqual([]);
});

it("refuses a viewer's change before it looks for the route", () => {
  const { response, calls } = ask("POST", "nope", { role: "viewer" });
  expect(response.status).toBe(403);
  expect(calls).toEqual([]);
});

it("answers 201 for what it created and 200 for what it changed", () => {
  const category = { name: "Food", kind: "expense" };
  expect(ask("POST", "categories", { body: category }).response).toEqual({
    status: 201,
    body: { data: "createCategory", batch: "batch" },
  });
  expect(ask("POST", "undo", { body: { batch: "b" } }).response.status).toBe(200);
});

it("answers 200 for an import that added nothing", () => {
  const body = {
    accountId: "a",
    name: "s.csv",
    format: "csv",
    key: "import-again",
    lines: [{ bookedOn: "2026-01-03", amountMinor: -450, description: "Coffee" }],
  };
  expect(ask("POST", "imports", { body }).response).toEqual({
    status: 200,
    body: { data: "importLines", batch: null },
  });
});

it("names an export after the workspace, in the format asked", () => {
  expect(ask("GET", "export").response).toMatchObject({
    file: { name: "home-co.csv", type: "text/csv; charset=utf-8" },
  });
  expect(ask("GET", "export", { query: "format=json" }).response).toMatchObject({
    file: { name: "home-co.json", type: "application/json" },
  });
  expect(ask("GET", "export", { query: "format=pdf" }).response.status).toBe(400);
});

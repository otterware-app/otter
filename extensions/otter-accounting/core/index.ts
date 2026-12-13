import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import {
  attempt,
  evaluate,
  fromBase64,
  interactionsFor,
  onOtterAccountChange,
  platform,
  subscribe,
  supervised,
  type CoreExtension,
  type ExtensionOperations,
} from "@otter/core/extension-kit";
import type { AccountingCalls } from "../shared/operations.ts";
import type { CreateEntry } from "@otter/contracts/accounting";
import { manifest } from "../manifest.ts";
import * as accounting from "./accounting.ts";
import { accountingTools } from "./tools.ts";

type Params = Record<string, unknown> | undefined;

/** An id is a word: it goes into a path. What a call carries besides is Accounting's to check. */
function ref(value: unknown, what = "request"): string {
  if (typeof value !== "string" || !/^[\w-]{1,64}$/.test(value))
    throw new Error(`Invalid Otter Accounting ${what}.`);
  return value;
}
const workspace = (p: Params) => ref(p?.workspace, "workspace");
const query = (p: Params) =>
  p?.query && typeof p.query === "object" ? (p.query as Record<string, unknown>) : {};

const operations = {
  "otterAccounting:status": () => evaluate(() => accounting.status()),
  "otterAccounting:saved": (p) =>
    attempt(() => {
      const what = p?.what;
      if (
        what !== "workspaces" &&
        what !== "overview" &&
        what !== "categories" &&
        what !== "entries"
      )
        throw new Error("Invalid Otter Accounting request.");
      return accounting.saved(what, what === "workspaces" ? "" : workspace(p), query(p));
    }),
  "otterAccounting:waiting": (params) => attempt(() => accounting.waiting(workspace(params))),
  "otterAccounting:discardWaiting": (params) =>
    attempt(() => accounting.discardWaiting(ref(params?.key))),
  "otterAccounting:workspaces": () => attempt(() => accounting.workspaces()),
  "otterAccounting:createWorkspace": (p) => attempt(() => accounting.createWorkspace(p?.input)),
  "otterAccounting:renameWorkspace": (p) =>
    attempt(() => {
      if (typeof p?.name !== "string") throw new Error("Give it a name.");
      return accounting.renameWorkspace(workspace(p), p.name);
    }),
  "otterAccounting:deleteWorkspace": (p) => attempt(() => accounting.deleteWorkspace(workspace(p))),
  "otterAccounting:overview": (p) => attempt(() => accounting.overview(workspace(p))),
  "otterAccounting:categories": (p) => attempt(() => accounting.categories(workspace(p))),
  "otterAccounting:entries": (p) => attempt(() => accounting.entries(workspace(p), query(p))),
  "otterAccounting:entry": (p) => attempt(() => accounting.entry(workspace(p), ref(p?.id))),
  "otterAccounting:imports": (p) => attempt(() => accounting.imports(workspace(p))),
  "otterAccounting:history": (p) => attempt(() => accounting.history(workspace(p))),
  "otterAccounting:createAccount": (p) =>
    attempt(() => accounting.createAccount(workspace(p), p?.input)),
  "otterAccounting:updateAccount": (p) =>
    attempt(() => accounting.updateAccount(workspace(p), ref(p?.id), p?.patch)),
  "otterAccounting:createCategory": (p) =>
    attempt(() => accounting.createCategory(workspace(p), p?.input)),
  "otterAccounting:updateCategory": (p) =>
    attempt(() => accounting.updateCategory(workspace(p), ref(p?.id), p?.patch)),
  "otterAccounting:addEntry": (p) =>
    attempt(() => {
      const input = p?.input as CreateEntry | undefined;
      ref(input?.key);
      return accounting.addEntry(workspace(p), input!);
    }),
  "otterAccounting:amendEntry": (p) =>
    attempt(() => accounting.amendEntry(workspace(p), ref(p?.id), p?.patch)),
  "otterAccounting:removeEntry": (p) =>
    attempt(() => accounting.removeEntry(workspace(p), ref(p?.id))),
  "otterAccounting:annotate": (p) =>
    attempt(() => {
      if (!Array.isArray(p?.ids)) throw new Error("Invalid Otter Accounting request.");
      return accounting.annotate(
        workspace(p),
        p.ids.map((id) => ref(id)),
        p.set,
      );
    }),
  "otterAccounting:previewImport": (p) =>
    attempt(() => accounting.previewImport(workspace(p), p?.input)),
  "otterAccounting:importLines": (p) =>
    attempt(() => accounting.importLines(workspace(p), p?.input)),
  "otterAccounting:proofs": (p) =>
    attempt(() => accounting.proofs(workspace(p), p?.unmatched === true)),
  "otterAccounting:addProof": (p) =>
    attempt(() => {
      if (
        typeof p?.name !== "string" ||
        typeof p.base64 !== "string" ||
        p.base64.length > 36_000_000
      )
        throw new Error("Invalid file.");
      return accounting.addProof(
        workspace(p),
        {
          name: p.name.slice(0, 255),
          type: typeof p.type === "string" ? p.type.slice(0, 200) : "",
          bytes: fromBase64(p.base64),
        },
        { entryId: p.entryId === undefined ? undefined : ref(p.entryId) },
      );
    }),
  "otterAccounting:proofFromMessage": (p) =>
    attempt(() => {
      const text = (value: unknown) =>
        typeof value === "string" && value.length > 0 && value.length <= 2000 ? value : undefined;
      const accountId = text(p?.accountId);
      const messageId = text(p?.messageId);
      const attachmentId = text(p?.attachmentId);
      if (!accountId || !messageId || (p.attachmentId !== undefined && !attachmentId))
        throw new Error("Invalid Otter Accounting request.");
      return accounting.proofFromMessage(
        workspace(p),
        { accountId, messageId, attachmentId },
        p?.entryId === undefined ? undefined : ref(p.entryId),
      );
    }),
  "otterAccounting:openProof": (p, origin) =>
    attempt(() =>
      accounting.openProof(
        workspace(p),
        ref(p?.id),
        typeof p?.name === "string" ? p.name.slice(0, 255) : "proof",
        interactionsFor(origin).userFiles,
      ),
    ),
  "otterAccounting:removeProof": (p) =>
    attempt(() => accounting.removeProof(workspace(p), ref(p?.id))),
  "otterAccounting:describeProof": (p) =>
    attempt(() => accounting.describeProof(workspace(p), ref(p?.id), p?.says)),
  "otterAccounting:proofMatches": (p) => attempt(() => accounting.proofMatches(workspace(p))),
  "otterAccounting:matchProofs": (p) =>
    attempt(() => accounting.matchProofs(workspace(p), p?.pairs)),
  "otterAccounting:tabs": (p) => attempt(() => accounting.tabs(workspace(p))),
  "otterAccounting:createTab": (p) => attempt(() => accounting.createTab(workspace(p), p?.input)),
  "otterAccounting:updateTab": (p) =>
    attempt(() => accounting.updateTab(workspace(p), ref(p?.id), p?.patch)),
  "otterAccounting:forecast": (p) => attempt(() => accounting.forecast(workspace(p))),
  "otterAccounting:setRecurring": (p) =>
    attempt(() => accounting.setRecurring(workspace(p), ref(p?.id), p?.off === true)),
  "otterAccounting:bankApplication": () => attempt(() => accounting.bankApplication()),
  "otterAccounting:setBankApplication": (p) =>
    attempt(() => accounting.setBankApplication(p?.input)),
  "otterAccounting:removeBankApplication": () => attempt(() => accounting.removeBankApplication()),
  "otterAccounting:banks": (p) =>
    attempt(() => {
      if (typeof p?.country !== "string" || !/^[A-Z]{2}$/.test(p.country))
        throw new Error("Choose a country.");
      return accounting.banks(workspace(p), p.country);
    }),
  "otterAccounting:feeds": (p) => attempt(() => accounting.feeds(workspace(p))),
  "otterAccounting:connectBank": (p) =>
    attempt(() => accounting.connectBank(workspace(p), p?.input)),
  "otterAccounting:syncFeeds": (p) =>
    attempt(() => accounting.syncFeeds(workspace(p), p?.id === undefined ? undefined : ref(p.id))),
  "otterAccounting:disconnectBank": (p) =>
    attempt(() => accounting.disconnectBank(workspace(p), ref(p?.id))),
  "otterAccounting:rules": (p) => attempt(() => accounting.rules(workspace(p))),
  "otterAccounting:previewRule": (p) =>
    attempt(() => accounting.previewRule(workspace(p), p?.match)),
  "otterAccounting:createRule": (p) => attempt(() => accounting.createRule(workspace(p), p?.input)),
  "otterAccounting:removeRule": (p) =>
    attempt(() => accounting.removeRule(workspace(p), ref(p?.id))),
  "otterAccounting:transfers": (p) => attempt(() => accounting.transfers(workspace(p))),
  "otterAccounting:pairTransfers": (p) =>
    attempt(() => {
      if (!Array.isArray(p?.pairs)) throw new Error("Invalid Otter Accounting request.");
      return accounting.pairTransfers(
        workspace(p),
        p.pairs.map((pair: unknown[]) => [ref(pair?.[0]), ref(pair?.[1])]),
      );
    }),
  "otterAccounting:unpairTransfer": (p) =>
    attempt(() => accounting.unpairTransfer(workspace(p), ref(p?.id))),
  "otterAccounting:addCounterpart": (p) =>
    attempt(() => accounting.addCounterpart(workspace(p), ref(p?.id), ref(p?.accountId))),
  "otterAccounting:undo": (p) => attempt(() => accounting.undo(workspace(p), ref(p?.batch))),
  "otterAccounting:exportFile": (p, origin) =>
    attempt(() => accounting.exportFile(workspace(p), query(p), interactionsFor(origin).userFiles)),
} satisfies ExtensionOperations<AccountingCalls>;

export default {
  manifest,
  operations,
  activate: ({ registerTools }) =>
    Effect.gen(function* () {
      registerTools(accountingTools);
      const run = yield* FiberSet.makeRuntime();
      yield* subscribe(() =>
        onOtterAccountChange(() =>
          run(supervised("Accounting.account", attempt(accounting.accountChanged))),
        ),
      );
    }),
  start: Effect.gen(function* () {
    const run = yield* FiberSet.makeRuntime();
    const flush = () => run(supervised("Accounting.flush", accounting.flush));
    yield* subscribe(() => accounting.onOnline(flush));
    yield* subscribe(() => platform().onResume(flush));
    flush();
  }),
} satisfies CoreExtension;

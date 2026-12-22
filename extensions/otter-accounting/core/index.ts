import * as Option from "effect/Option";
import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import {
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
import { entryInput } from "./local.ts";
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
const readQuery = S.decodeUnknownOption(S.Record(recordKey, S.Unknown));
const readEntry = S.decodeUnknownSync(entryInput);
const query = (p: Params) => Option.getOrUndefined(readQuery(p?.query)) ?? {};

const validated = <A>(prepare: () => Effect.Effect<A, Error>) => Effect.flatten(evaluate(prepare));

const operations = {
  "otterAccounting:status": () => evaluate(() => accounting.status()),
  "otterAccounting:saved": (p) =>
    validated(() => {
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
  "otterAccounting:waiting": (params) => validated(() => accounting.waiting(workspace(params))),
  "otterAccounting:discardWaiting": (params) =>
    validated(() => accounting.discardWaiting(ref(params?.key))),
  "otterAccounting:workspaces": () => accounting.workspaces(),
  "otterAccounting:createWorkspace": (p) => validated(() => accounting.createWorkspace(p?.input)),
  "otterAccounting:renameWorkspace": (p) =>
    validated(() => {
      if (typeof p?.name !== "string") throw new Error("Give it a name.");
      return accounting.renameWorkspace(workspace(p), p.name);
    }),
  "otterAccounting:deleteWorkspace": (p) =>
    validated(() => accounting.deleteWorkspace(workspace(p))),
  "otterAccounting:overview": (p) => validated(() => accounting.overview(workspace(p))),
  "otterAccounting:categories": (p) => validated(() => accounting.categories(workspace(p))),
  "otterAccounting:entries": (p) => validated(() => accounting.entries(workspace(p), query(p))),
  "otterAccounting:entry": (p) => validated(() => accounting.entry(workspace(p), ref(p?.id))),
  "otterAccounting:imports": (p) => validated(() => accounting.imports(workspace(p))),
  "otterAccounting:history": (p) => validated(() => accounting.history(workspace(p))),
  "otterAccounting:createAccount": (p) =>
    validated(() => accounting.createAccount(workspace(p), p?.input)),
  "otterAccounting:updateAccount": (p) =>
    validated(() => accounting.updateAccount(workspace(p), ref(p?.id), p?.patch)),
  "otterAccounting:createCategory": (p) =>
    validated(() => accounting.createCategory(workspace(p), p?.input)),
  "otterAccounting:updateCategory": (p) =>
    validated(() => accounting.updateCategory(workspace(p), ref(p?.id), p?.patch)),
  "otterAccounting:addEntry": (p) =>
    validated(() => {
      const input = readEntry(p?.input);
      ref(input.key);
      return accounting.addEntry(workspace(p), input);
    }),
  "otterAccounting:amendEntry": (p) =>
    validated(() => accounting.amendEntry(workspace(p), ref(p?.id), p?.patch)),
  "otterAccounting:removeEntry": (p) =>
    validated(() => accounting.removeEntry(workspace(p), ref(p?.id))),
  "otterAccounting:annotate": (p) =>
    validated(() => {
      if (!Array.isArray(p?.ids)) throw new Error("Invalid Otter Accounting request.");
      return accounting.annotate(
        workspace(p),
        p.ids.map((id) => ref(id)),
        p.set,
      );
    }),
  "otterAccounting:previewImport": (p) =>
    validated(() => accounting.previewImport(workspace(p), p?.input)),
  "otterAccounting:importLines": (p) =>
    validated(() => accounting.importLines(workspace(p), p?.input)),
  "otterAccounting:proofs": (p) =>
    validated(() => accounting.proofs(workspace(p), p?.unmatched === true)),
  "otterAccounting:addProof": (p) =>
    validated(() => {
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
    validated(() => {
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
    validated(() =>
      accounting.openProof(
        workspace(p),
        ref(p?.id),
        typeof p?.name === "string" ? p.name.slice(0, 255) : "proof",
        interactionsFor(origin).userFiles,
      ),
    ),
  "otterAccounting:removeProof": (p) =>
    validated(() => accounting.removeProof(workspace(p), ref(p?.id))),
  "otterAccounting:describeProof": (p) =>
    validated(() => accounting.describeProof(workspace(p), ref(p?.id), p?.says)),
  "otterAccounting:proofMatches": (p) => validated(() => accounting.proofMatches(workspace(p))),
  "otterAccounting:matchProofs": (p) =>
    validated(() => accounting.matchProofs(workspace(p), p?.pairs)),
  "otterAccounting:tabs": (p) => validated(() => accounting.tabs(workspace(p))),
  "otterAccounting:createTab": (p) => validated(() => accounting.createTab(workspace(p), p?.input)),
  "otterAccounting:updateTab": (p) =>
    validated(() => accounting.updateTab(workspace(p), ref(p?.id), p?.patch)),
  "otterAccounting:forecast": (p) => validated(() => accounting.forecast(workspace(p))),
  "otterAccounting:setRecurring": (p) =>
    validated(() => accounting.setRecurring(workspace(p), ref(p?.id), p?.off === true)),
  "otterAccounting:bankApplication": () => accounting.bankApplication(),
  "otterAccounting:setBankApplication": (p) =>
    validated(() => accounting.setBankApplication(p?.input)),
  "otterAccounting:removeBankApplication": () => accounting.removeBankApplication(),
  "otterAccounting:banks": (p) =>
    validated(() => {
      if (typeof p?.country !== "string" || !/^[A-Z]{2}$/.test(p.country))
        throw new Error("Choose a country.");
      return accounting.banks(workspace(p), p.country);
    }),
  "otterAccounting:feeds": (p) => validated(() => accounting.feeds(workspace(p))),
  "otterAccounting:connectBank": (p) =>
    validated(() => accounting.connectBank(workspace(p), p?.input)),
  "otterAccounting:syncFeeds": (p) =>
    validated(() =>
      accounting.syncFeeds(workspace(p), p?.id === undefined ? undefined : ref(p.id)),
    ),
  "otterAccounting:disconnectBank": (p) =>
    validated(() => accounting.disconnectBank(workspace(p), ref(p?.id))),
  "otterAccounting:rules": (p) => validated(() => accounting.rules(workspace(p))),
  "otterAccounting:previewRule": (p) =>
    validated(() => accounting.previewRule(workspace(p), p?.match)),
  "otterAccounting:createRule": (p) =>
    validated(() => accounting.createRule(workspace(p), p?.input)),
  "otterAccounting:removeRule": (p) =>
    validated(() => accounting.removeRule(workspace(p), ref(p?.id))),
  "otterAccounting:transfers": (p) => validated(() => accounting.transfers(workspace(p))),
  "otterAccounting:pairTransfers": (p) =>
    validated(() => {
      if (!Array.isArray(p?.pairs)) throw new Error("Invalid Otter Accounting request.");
      return accounting.pairTransfers(
        workspace(p),
        p.pairs.map((pair: unknown[]) => [ref(pair?.[0]), ref(pair?.[1])]),
      );
    }),
  "otterAccounting:unpairTransfer": (p) =>
    validated(() => accounting.unpairTransfer(workspace(p), ref(p?.id))),
  "otterAccounting:addCounterpart": (p) =>
    validated(() => accounting.addCounterpart(workspace(p), ref(p?.id), ref(p?.accountId))),
  "otterAccounting:undo": (p) => validated(() => accounting.undo(workspace(p), ref(p?.batch))),
  "otterAccounting:exportFile": (p, origin) =>
    validated(() =>
      accounting.exportFile(workspace(p), query(p), interactionsFor(origin).userFiles),
    ),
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
          run(supervised("Accounting.account", accounting.accountChanged())),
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

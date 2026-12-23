import * as S from "effect/Schema";
import { Rpc, RpcGroup } from "effect/rpc";
import { RequestFailure } from "../failures.ts";
import {
  entryQuerySchema,
  entryListSchema,
  overviewSchema,
  workspaceSchema,
  categorySchema,
  createWorkspaceSchema,
  entryDetailSchema,
  importSchema,
  batchSchema,
  createAccountSchema,
  accountSchema,
  updateAccountSchema,
  createCategorySchema,
  updateCategorySchema,
  createEntrySchema,
  entrySchema,
  amendEntrySchema,
  layerPatchSchema,
  importLineSchema,
  importPreviewSchema,
  importRequestSchema,
  proofSchema,
  proofSaysSchema,
  proofMatchSchema,
  bankApplicationSchema,
  setBankApplicationSchema,
  bankSchema,
  feedSchema,
  connectBankSchema,
  connectBankResponseSchema,
  tabSchema,
  createTabSchema,
  updateTabSchema,
  forecastSchema,
  ruleSchema,
  ruleMatchSchema,
  rulePreviewSchema,
  createRuleSchema,
  transferSuggestionSchema,
  exportFormatSchema,
} from "../accounting.ts";
import { array } from "./schema.ts";

const kept = S.Literals(["entries", "categories", "workspaces", "overview"]);
const savedList = S.Union([
  entryListSchema,
  S.Struct({ data: S.Union([overviewSchema, array(workspaceSchema), array(categorySchema)]) }),
]);
const waiting = S.Struct({
  workspace: S.String,
  input: S.toEncoded(createEntrySchema),
  at: S.Finite,
  error: S.optional(S.String),
});

export const Accounting = RpcGroup.make(
  Rpc.make("otterAccounting:status", {
    success: S.Struct({ connected: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:saved", {
    payload: S.Struct({
      what: kept,
      workspace: S.optional(S.String),
      query: S.optional(S.toEncoded(entryQuerySchema)),
    }),
    success: S.NullOr(S.Struct({ at: S.Finite, data: savedList })),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:workspaces", {
    success: array(workspaceSchema),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:createWorkspace", {
    payload: S.Struct({ input: S.toEncoded(createWorkspaceSchema) }),
    success: workspaceSchema,
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:renameWorkspace", {
    payload: S.Struct({ workspace: S.String, name: S.String }),
    success: workspaceSchema,
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:deleteWorkspace", {
    payload: S.Struct({ workspace: S.String }),
    success: S.Null,
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:overview", {
    payload: S.Struct({ workspace: S.String }),
    success: overviewSchema,
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:categories", {
    payload: S.Struct({ workspace: S.String }),
    success: array(categorySchema),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:entries", {
    payload: S.Struct({ workspace: S.String, query: S.toEncoded(entryQuerySchema) }),
    success: entryListSchema,
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:entry", {
    payload: S.Struct({ workspace: S.String, id: S.String }),
    success: entryDetailSchema,
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:imports", {
    payload: S.Struct({ workspace: S.String }),
    success: array(importSchema),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:history", {
    payload: S.Struct({ workspace: S.String }),
    success: batchSchema,
    error: RequestFailure,
    stream: true,
  }),
  Rpc.make("otterAccounting:createAccount", {
    payload: S.Struct({ workspace: S.String, input: S.toEncoded(createAccountSchema) }),
    success: S.Struct({ data: accountSchema, batch: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:updateAccount", {
    payload: S.Struct({ workspace: S.String, id: S.String, patch: updateAccountSchema }),
    success: S.Struct({ data: accountSchema, batch: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:createCategory", {
    payload: S.Struct({ workspace: S.String, input: S.toEncoded(createCategorySchema) }),
    success: S.Struct({ data: categorySchema, batch: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:updateCategory", {
    payload: S.Struct({ workspace: S.String, id: S.String, patch: updateCategorySchema }),
    success: S.Struct({ data: categorySchema, batch: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:addEntry", {
    payload: S.Struct({ workspace: S.String, input: S.toEncoded(createEntrySchema) }),
    success: S.Struct({
      entry: S.NullOr(entrySchema),
      batch: S.NullOr(S.String),
      waiting: S.Boolean,
    }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:waiting", {
    payload: S.Struct({ workspace: S.String }),
    success: array(waiting),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:discardWaiting", {
    payload: S.Struct({ key: S.String }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:amendEntry", {
    payload: S.Struct({ workspace: S.String, id: S.String, patch: amendEntrySchema }),
    success: S.Struct({ data: entrySchema, batch: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:removeEntry", {
    payload: S.Struct({ workspace: S.String, id: S.String }),
    success: S.Struct({ data: S.Null, batch: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:annotate", {
    payload: S.Struct({
      workspace: S.String,
      ids: array(S.String),
      set: S.toEncoded(layerPatchSchema),
    }),
    success: S.Struct({ data: S.Struct({ changed: S.Finite }), batch: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:previewImport", {
    payload: S.Struct({
      workspace: S.String,
      input: S.Struct({ accountId: S.String, lines: array(S.toEncoded(importLineSchema)) }),
    }),
    success: importPreviewSchema,
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:importLines", {
    payload: S.Struct({ workspace: S.String, input: S.toEncoded(importRequestSchema) }),
    success: S.Struct({ data: importSchema, batch: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:proofs", {
    payload: S.Struct({ workspace: S.String, unmatched: S.Boolean }),
    success: array(proofSchema),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:addProof", {
    payload: S.Struct({
      workspace: S.String,
      entryId: S.optional(S.String),
      name: S.String,
      type: S.String,
      base64: S.String,
    }),
    success: S.Struct({ data: proofSchema, batch: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:proofFromMessage", {
    payload: S.Struct({
      workspace: S.String,
      entryId: S.optional(S.String),
      accountId: S.String,
      messageId: S.String,
      attachmentId: S.optional(S.String),
    }),
    success: S.Struct({ data: proofSchema, batch: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:openProof", {
    payload: S.Struct({ workspace: S.String, id: S.String, name: S.String }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:removeProof", {
    payload: S.Struct({ workspace: S.String, id: S.String }),
    success: S.Struct({ data: S.Null, batch: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:describeProof", {
    payload: S.Struct({ workspace: S.String, id: S.String, says: S.NullOr(proofSaysSchema) }),
    success: S.Struct({ data: proofSchema, batch: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:proofMatches", {
    payload: S.Struct({ workspace: S.String }),
    success: array(proofMatchSchema),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:matchProofs", {
    payload: S.Struct({
      workspace: S.String,
      pairs: array(S.mutable(S.Tuple([S.String, S.String]))),
    }),
    success: S.Struct({ data: S.Struct({ matched: S.Finite }), batch: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:bankApplication", {
    success: bankApplicationSchema,
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:setBankApplication", {
    payload: S.Struct({ input: setBankApplicationSchema }),
    success: bankApplicationSchema,
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:removeBankApplication", {
    success: bankApplicationSchema,
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:banks", {
    payload: S.Struct({ workspace: S.String, country: S.String }),
    success: array(bankSchema),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:feeds", {
    payload: S.Struct({ workspace: S.String }),
    success: array(feedSchema),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:connectBank", {
    payload: S.Struct({ workspace: S.String, input: connectBankSchema }),
    success: connectBankResponseSchema,
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:syncFeeds", {
    payload: S.Struct({ workspace: S.String, id: S.optional(S.String) }),
    success: array(feedSchema),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:disconnectBank", {
    payload: S.Struct({ workspace: S.String, id: S.String }),
    success: array(feedSchema),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:tabs", {
    payload: S.Struct({ workspace: S.String }),
    success: array(tabSchema),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:createTab", {
    payload: S.Struct({ workspace: S.String, input: S.toEncoded(createTabSchema) }),
    success: S.Struct({ data: tabSchema, batch: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:updateTab", {
    payload: S.Struct({ workspace: S.String, id: S.String, patch: updateTabSchema }),
    success: S.Struct({ data: tabSchema, batch: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:forecast", {
    payload: S.Struct({ workspace: S.String }),
    success: forecastSchema,
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:setRecurring", {
    payload: S.Struct({ workspace: S.String, id: S.String, off: S.Boolean }),
    success: S.Struct({ data: S.Null, batch: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:rules", {
    payload: S.Struct({ workspace: S.String }),
    success: array(ruleSchema),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:previewRule", {
    payload: S.Struct({ workspace: S.String, match: ruleMatchSchema }),
    success: rulePreviewSchema,
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:createRule", {
    payload: S.Struct({ workspace: S.String, input: S.toEncoded(createRuleSchema) }),
    success: S.Struct({
      data: S.Struct({ rule: ruleSchema, applied: S.Finite }),
      batch: S.NullOr(S.String),
    }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:removeRule", {
    payload: S.Struct({ workspace: S.String, id: S.String }),
    success: S.Struct({ data: S.Null, batch: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:transfers", {
    payload: S.Struct({ workspace: S.String }),
    success: array(transferSuggestionSchema),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:pairTransfers", {
    payload: S.Struct({
      workspace: S.String,
      pairs: array(S.mutable(S.Tuple([S.String, S.String]))),
    }),
    success: S.Struct({ data: S.Struct({ paired: S.Finite }), batch: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:unpairTransfer", {
    payload: S.Struct({ workspace: S.String, id: S.String }),
    success: S.Struct({ data: S.Null, batch: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:addCounterpart", {
    payload: S.Struct({ workspace: S.String, id: S.String, accountId: S.String }),
    success: S.Struct({ data: entrySchema, batch: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:undo", {
    payload: S.Struct({ workspace: S.String, batch: S.String }),
    success: S.Struct({
      data: S.Struct({ reverted: S.Finite, skipped: S.Finite }),
      batch: S.NullOr(S.String),
    }),
    error: RequestFailure,
  }),
  Rpc.make("otterAccounting:exportFile", {
    payload: S.Struct({
      workspace: S.String,
      query: S.Struct({
        source: S.optional(S.Literals(["import", "manual"])),
        proof: S.optional(S.Literals(["missing", "attached", "none"])),
        account: S.optional(S.String),
        direction: S.optional(S.Literals(["in", "out"])),
        category: S.optional(S.String),
        tab: S.optional(S.String),
        from: S.optional(S.String),
        to: S.optional(S.String),
        min: S.optional(S.Unknown),
        max: S.optional(S.Unknown),
        tag: S.optional(S.String),
        transfers: S.optional(S.Literals(["only", "hide"])),
        q: S.optional(S.String),
        sort: S.optional(S.Literals(["newest", "oldest", "highest", "lowest"])),
        format: exportFormatSchema,
      }),
    }),
    success: S.Boolean,
    error: RequestFailure,
  }),
);

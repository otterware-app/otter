import type {
  Account,
  AmendEntry,
  ApiChanged,
  ApiSuccess,
  Bank,
  BankApplication,
  Batch,
  Category,
  ConnectBank,
  ConnectBankResponse,
  CreateAccount,
  CreateCategory,
  CreateEntry,
  CreateRule,
  CreateWorkspace,
  Entry,
  EntryDetail,
  EntryFilter,
  EntryList,
  ExportFormat,
  Expected,
  Feed,
  Forecast,
  Import,
  ImportLine,
  ImportPreview,
  ImportRequest,
  LayerPatch,
  Overview,
  PendingLine,
  Proof,
  ProofMatch,
  ProofSays,
  Recurring,
  Rule,
  RuleMatch,
  SetBankApplication,
  CreateTab,
  Tab,
  UpdateTab,
  RulePreview,
  TransferSuggestion,
  UpdateAccount,
  UpdateCategory,
  Workspace,
} from "@otter/contracts/accounting";

export type {
  Account,
  Bank,
  BankApplication,
  Batch,
  Category,
  CreateEntry,
  Entry,
  EntryDetail,
  EntryFilter,
  EntryList,
  Expected,
  Feed,
  Forecast,
  Import,
  ImportLine,
  ImportPreview,
  LayerPatch,
  Overview,
  PendingLine,
  Proof,
  ProofMatch,
  ProofSays,
  Recurring,
  Rule,
  RulePreview,
  Tab,
  TransferSuggestion,
  Workspace,
};

/** An entry made while Accounting couldn't be reached. `error`: Accounting refused it since. */
export type Waiting = { workspace: string; input: CreateEntry; at: number; error?: string };
export type Kept = "workspaces" | "overview" | "categories" | "entries";
export type SavedList = ApiSuccess<Workspace[] | Category[] | Overview> | EntryList;
export type EntryQuery = EntryFilter & { cursor?: string; limit?: number };

export interface AccountingCalls {
  "otterAccounting:status"(): { connected: boolean };
  "otterAccounting:saved"(params: {
    what: Kept;
    workspace?: string;
    query?: EntryQuery;
  }): { at: number; data: SavedList } | null;
  "otterAccounting:workspaces"(): Workspace[];
  "otterAccounting:createWorkspace"(params: { input: CreateWorkspace }): Workspace;
  "otterAccounting:renameWorkspace"(params: { workspace: string; name: string }): Workspace;
  "otterAccounting:deleteWorkspace"(params: { workspace: string }): null;
  "otterAccounting:overview"(params: { workspace: string }): Overview;
  "otterAccounting:categories"(params: { workspace: string }): Category[];
  "otterAccounting:entries"(params: { workspace: string; query: EntryQuery }): EntryList;
  "otterAccounting:entry"(params: { workspace: string; id: string }): EntryDetail;
  "otterAccounting:imports"(params: { workspace: string }): Import[];
  "otterAccounting:history"(params: { workspace: string }): Batch[];
  "otterAccounting:createAccount"(params: {
    workspace: string;
    input: CreateAccount;
  }): ApiChanged<Account>;
  "otterAccounting:updateAccount"(params: {
    workspace: string;
    id: string;
    patch: UpdateAccount;
  }): ApiChanged<Account>;
  "otterAccounting:createCategory"(params: {
    workspace: string;
    input: CreateCategory;
  }): ApiChanged<Category>;
  "otterAccounting:updateCategory"(params: {
    workspace: string;
    id: string;
    patch: UpdateCategory;
  }): ApiChanged<Category>;
  "otterAccounting:addEntry"(params: { workspace: string; input: CreateEntry }): {
    entry: Entry | null;
    batch: string | null;
    waiting: boolean;
  };
  "otterAccounting:waiting"(params: { workspace: string }): Waiting[];
  "otterAccounting:discardWaiting"(params: { key: string }): void;
  "otterAccounting:amendEntry"(params: {
    workspace: string;
    id: string;
    patch: AmendEntry;
  }): ApiChanged<Entry>;
  "otterAccounting:removeEntry"(params: { workspace: string; id: string }): ApiChanged<null>;
  "otterAccounting:annotate"(params: {
    workspace: string;
    ids: string[];
    set: LayerPatch;
  }): ApiChanged<{ changed: number }>;
  "otterAccounting:previewImport"(params: {
    workspace: string;
    input: { accountId: string; lines: ImportLine[] };
  }): ImportPreview;
  "otterAccounting:importLines"(params: {
    workspace: string;
    input: ImportRequest;
  }): ApiChanged<Import>;
  "otterAccounting:proofs"(params: { workspace: string; unmatched: boolean }): Proof[];
  "otterAccounting:addProof"(
    params: { workspace: string; entryId?: string } & {
      name: string;
      type: string;
      base64: string;
    },
  ): ApiChanged<Proof>;
  "otterAccounting:proofFromMessage"(
    params: { workspace: string; entryId?: string } & {
      accountId: string;
      messageId: string;
      attachmentId?: string;
    },
  ): ApiChanged<Proof>;
  "otterAccounting:openProof"(params: { workspace: string; id: string; name: string }): void;
  "otterAccounting:removeProof"(params: { workspace: string; id: string }): ApiChanged<null>;
  "otterAccounting:describeProof"(params: {
    workspace: string;
    id: string;
    says: ProofSays | null;
  }): ApiChanged<Proof>;
  "otterAccounting:proofMatches"(params: { workspace: string }): ProofMatch[];
  "otterAccounting:matchProofs"(params: {
    workspace: string;
    pairs: [proof: string, entry: string][];
  }): ApiChanged<{ matched: number }>;
  "otterAccounting:bankApplication"(): BankApplication;
  "otterAccounting:setBankApplication"(params: { input: SetBankApplication }): BankApplication;
  "otterAccounting:removeBankApplication"(): BankApplication;
  "otterAccounting:banks"(params: { workspace: string; country: string }): Bank[];
  "otterAccounting:feeds"(params: { workspace: string }): Feed[];
  "otterAccounting:connectBank"(params: {
    workspace: string;
    input: ConnectBank;
  }): ConnectBankResponse;
  "otterAccounting:syncFeeds"(params: { workspace: string; id?: string }): Feed[];
  "otterAccounting:disconnectBank"(params: { workspace: string; id: string }): Feed[];
  "otterAccounting:tabs"(params: { workspace: string }): Tab[];
  "otterAccounting:createTab"(params: { workspace: string; input: CreateTab }): ApiChanged<Tab>;
  "otterAccounting:updateTab"(params: {
    workspace: string;
    id: string;
    patch: UpdateTab;
  }): ApiChanged<Tab>;
  "otterAccounting:forecast"(params: { workspace: string }): Forecast;
  "otterAccounting:setRecurring"(params: {
    workspace: string;
    id: string;
    off: boolean;
  }): ApiChanged<null>;
  "otterAccounting:rules"(params: { workspace: string }): Rule[];
  "otterAccounting:previewRule"(params: { workspace: string; match: RuleMatch }): RulePreview;
  "otterAccounting:createRule"(params: {
    workspace: string;
    input: CreateRule;
  }): ApiChanged<{ rule: Rule; applied: number }>;
  "otterAccounting:removeRule"(params: { workspace: string; id: string }): ApiChanged<null>;
  "otterAccounting:transfers"(params: { workspace: string }): TransferSuggestion[];
  "otterAccounting:pairTransfers"(params: {
    workspace: string;
    pairs: [string, string][];
  }): ApiChanged<{ paired: number }>;
  "otterAccounting:unpairTransfer"(params: { workspace: string; id: string }): ApiChanged<null>;
  "otterAccounting:addCounterpart"(params: {
    workspace: string;
    id: string;
    accountId: string;
  }): ApiChanged<Entry>;
  "otterAccounting:undo"(params: {
    workspace: string;
    batch: string;
  }): ApiChanged<{ reverted: number; skipped: number }>;
  "otterAccounting:exportFile"(params: {
    workspace: string;
    query: EntryFilter & { format: ExportFormat };
  }): boolean;
}

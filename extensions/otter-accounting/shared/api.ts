import type {
  Account,
  AmendEntry,
  ApiChanged,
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
import { ipc, task } from "@otter/client/bridge";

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
export type EntryQuery = EntryFilter & { cursor?: string; limit?: number };

const call = <T>(channel: string, params: Record<string, unknown> = {}) =>
  task<T>(`otterAccounting:${channel}`, params);

export const accountingApi = {
  status: (): Promise<{ connected: boolean }> => ipc("otterAccounting:status"),
  /** The list as it was last seen here: for before Accounting answers, and when it can't. */
  saved: <T>(
    what: Kept,
    workspace?: string,
    query?: EntryQuery,
  ): Promise<{ at: number; data: T } | null> =>
    ipc("otterAccounting:saved", { what, workspace, query }),

  workspaces: (): Promise<Workspace[]> => call("workspaces"),
  createWorkspace: (input: CreateWorkspace): Promise<Workspace> =>
    call("createWorkspace", { input }),
  renameWorkspace: (workspace: string, name: string): Promise<Workspace> =>
    call("renameWorkspace", { workspace, name }),
  deleteWorkspace: (workspace: string): Promise<null> => call("deleteWorkspace", { workspace }),

  overview: (workspace: string): Promise<Overview> => call("overview", { workspace }),
  categories: (workspace: string): Promise<Category[]> => call("categories", { workspace }),
  entries: (workspace: string, query: EntryQuery): Promise<EntryList> =>
    call("entries", { workspace, query }),
  entry: (workspace: string, id: string): Promise<EntryDetail> => call("entry", { workspace, id }),
  imports: (workspace: string): Promise<Import[]> => call("imports", { workspace }),
  history: (workspace: string): Promise<Batch[]> => call("history", { workspace }),

  createAccount: (workspace: string, input: CreateAccount): Promise<ApiChanged<Account>> =>
    call("createAccount", { workspace, input }),
  updateAccount: (
    workspace: string,
    id: string,
    patch: UpdateAccount,
  ): Promise<ApiChanged<Account>> => call("updateAccount", { workspace, id, patch }),
  createCategory: (workspace: string, input: CreateCategory): Promise<ApiChanged<Category>> =>
    call("createCategory", { workspace, input }),
  updateCategory: (
    workspace: string,
    id: string,
    patch: UpdateCategory,
  ): Promise<ApiChanged<Category>> => call("updateCategory", { workspace, id, patch }),

  /** `waiting`: Accounting couldn't be reached, and the entry is kept here to send later. */
  addEntry: (
    workspace: string,
    input: CreateEntry,
  ): Promise<{ entry: Entry | null; batch: string | null; waiting: boolean }> =>
    call("addEntry", { workspace, input }),
  waiting: (workspace: string): Promise<Waiting[]> => ipc("otterAccounting:waiting", { workspace }),
  discardWaiting: (key: string): Promise<void> => ipc("otterAccounting:discardWaiting", { key }),
  amendEntry: (workspace: string, id: string, patch: AmendEntry): Promise<ApiChanged<Entry>> =>
    call("amendEntry", { workspace, id, patch }),
  removeEntry: (workspace: string, id: string): Promise<ApiChanged<null>> =>
    call("removeEntry", { workspace, id }),
  annotate: (
    workspace: string,
    ids: string[],
    set: LayerPatch,
  ): Promise<ApiChanged<{ changed: number }>> => call("annotate", { workspace, ids, set }),

  previewImport: (
    workspace: string,
    input: { accountId: string; lines: ImportLine[] },
  ): Promise<ImportPreview> => call("previewImport", { workspace, input }),
  importLines: (workspace: string, input: ImportRequest): Promise<ApiChanged<Import>> =>
    call("importLines", { workspace, input }),

  proofs: (workspace: string, unmatched = false): Promise<Proof[]> =>
    call("proofs", { workspace, unmatched }),
  /** Keeps a file as proof: on `entryId`, or waiting to be matched. */
  addProof: (
    workspace: string,
    file: { name: string; type: string; base64: string },
    entryId?: string,
  ): Promise<ApiChanged<Proof>> => call("addProof", { workspace, ...file, entryId }),
  /** An email's attachment (or the email itself) as proof. */
  proofFromMessage: (
    workspace: string,
    from: { accountId: string; messageId: string; attachmentId?: string },
    entryId?: string,
  ): Promise<ApiChanged<Proof>> => call("proofFromMessage", { workspace, ...from, entryId }),
  openProof: (workspace: string, id: string, name: string): Promise<void> =>
    call("openProof", { workspace, id, name }),
  removeProof: (workspace: string, id: string): Promise<ApiChanged<null>> =>
    call("removeProof", { workspace, id }),
  /** What a proof says (its total, day and issuer); null: nothing is known of it. */
  describeProof: (
    workspace: string,
    id: string,
    says: ProofSays | null,
  ): Promise<ApiChanged<Proof>> => call("describeProof", { workspace, id, says }),
  /** Each waiting proof that has been read, with the one entry it looks to be for. */
  proofMatches: (workspace: string): Promise<ProofMatch[]> => call("proofMatches", { workspace }),
  /** Each a proof and the entry it goes on. */
  matchProofs: (
    workspace: string,
    pairs: [proof: string, entry: string][],
  ): Promise<ApiChanged<{ matched: number }>> => call("matchProofs", { workspace, pairs }),

  /** Your own Enable Banking application (one, for every workspace you own), and the redirect URL to register with it. */
  bankApplication: (): Promise<BankApplication> => call("bankApplication"),
  setBankApplication: (input: SetBankApplication): Promise<BankApplication> =>
    call("setBankApplication", { input }),
  /** Ends every connection made with it. */
  removeBankApplication: (): Promise<BankApplication> => call("removeBankApplication"),
  /** The banks of a country that can be connected. */
  banks: (workspace: string, country: string): Promise<Bank[]> =>
    call("banks", { workspace, country }),
  feeds: (workspace: string): Promise<Feed[]> => call("feeds", { workspace }),
  /** `url`: where the user gives consent at their bank; null when the connection is already made. */
  connectBank: (workspace: string, input: ConnectBank): Promise<ConnectBankResponse> =>
    call("connectBank", { workspace, input }),
  syncFeeds: (workspace: string, id?: string): Promise<Feed[]> =>
    call("syncFeeds", { workspace, id }),
  disconnectBank: (workspace: string, id: string): Promise<Feed[]> =>
    call("disconnectBank", { workspace, id }),

  /** Money owed between the workspace and someone, each with what its entries add up to. */
  tabs: (workspace: string): Promise<Tab[]> => call("tabs", { workspace }),
  createTab: (workspace: string, input: CreateTab): Promise<ApiChanged<Tab>> =>
    call("createTab", { workspace, input }),
  updateTab: (workspace: string, id: string, patch: UpdateTab): Promise<ApiChanged<Tab>> =>
    call("updateTab", { workspace, id, patch }),

  /** What recurs in the ledger, and where it takes each account over the next two months. */
  forecast: (workspace: string): Promise<Forecast> => call("forecast", { workspace }),
  /** `off`: this series isn't one to expect. */
  setRecurring: (workspace: string, id: string, off: boolean): Promise<ApiChanged<null>> =>
    call("setRecurring", { workspace, id, off }),

  rules: (workspace: string): Promise<Rule[]> => call("rules", { workspace }),
  /** What a rule would match in the ledger as it is, before the rule exists. */
  previewRule: (workspace: string, match: RuleMatch): Promise<RulePreview> =>
    call("previewRule", { workspace, match }),
  createRule: (
    workspace: string,
    input: CreateRule,
  ): Promise<ApiChanged<{ rule: Rule; applied: number }>> =>
    call("createRule", { workspace, input }),
  removeRule: (workspace: string, id: string): Promise<ApiChanged<null>> =>
    call("removeRule", { workspace, id }),

  /** Entries that look like the two sides of one transfer, not yet paired. */
  transfers: (workspace: string): Promise<TransferSuggestion[]> => call("transfers", { workspace }),
  pairTransfers: (
    workspace: string,
    pairs: [string, string][],
  ): Promise<ApiChanged<{ paired: number }>> => call("pairTransfers", { workspace, pairs }),
  unpairTransfer: (workspace: string, id: string): Promise<ApiChanged<null>> =>
    call("unpairTransfer", { workspace, id }),
  /** Adds an entry's other side by hand in `accountId` (a wallet has no statement) and pairs them. */
  addCounterpart: (workspace: string, id: string, accountId: string): Promise<ApiChanged<Entry>> =>
    call("addCounterpart", { workspace, id, accountId }),

  undo: (
    workspace: string,
    batch: string,
  ): Promise<ApiChanged<{ reverted: number; skipped: number }>> =>
    call("undo", { workspace, batch }),
  /** Saves the file where the user chooses. False: they chose nowhere. */
  exportFile: (
    workspace: string,
    query: EntryFilter & { format: ExportFormat },
  ): Promise<boolean> => call("exportFile", { workspace, query }),
};

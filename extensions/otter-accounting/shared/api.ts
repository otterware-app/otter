import { clientFor } from "@otter/client/bridge";
import type {
  AmendEntry,
  ConnectBank,
  CreateAccount,
  CreateCategory,
  CreateRule,
  CreateWorkspace,
  ExportFormat,
  ImportRequest,
  RuleMatch,
  SetBankApplication,
  CreateTab,
  UpdateTab,
  UpdateAccount,
  UpdateCategory,
} from "@otter/contracts/accounting";
import type {
  AccountingCalls,
  Kept,
  EntryQuery,
  CreateEntry,
  EntryFilter,
  ImportLine,
  LayerPatch,
  ProofSays,
} from "./operations.ts";
export type {
  Waiting,
  Kept,
  EntryQuery,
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
} from "./operations.ts";

const ipc = clientFor<AccountingCalls>();

export const accountingApi = {
  status: () => ipc("otterAccounting:status"),
  /** The list as it was last seen here: for before Accounting answers, and when it can't. */
  saved: (what: Kept, workspace?: string, query?: EntryQuery) =>
    ipc("otterAccounting:saved", { what, workspace, query }),

  workspaces: () => ipc("otterAccounting:workspaces"),
  createWorkspace: (input: CreateWorkspace) => ipc("otterAccounting:createWorkspace", { input }),
  renameWorkspace: (workspace: string, name: string) =>
    ipc("otterAccounting:renameWorkspace", { workspace, name }),
  deleteWorkspace: (workspace: string) => ipc("otterAccounting:deleteWorkspace", { workspace }),

  overview: (workspace: string) => ipc("otterAccounting:overview", { workspace }),
  categories: (workspace: string) => ipc("otterAccounting:categories", { workspace }),
  entries: (workspace: string, query: EntryQuery) =>
    ipc("otterAccounting:entries", { workspace, query }),
  entry: (workspace: string, id: string) => ipc("otterAccounting:entry", { workspace, id }),
  imports: (workspace: string) => ipc("otterAccounting:imports", { workspace }),
  history: (workspace: string) => ipc("otterAccounting:history", { workspace }),

  createAccount: (workspace: string, input: CreateAccount) =>
    ipc("otterAccounting:createAccount", { workspace, input }),
  updateAccount: (workspace: string, id: string, patch: UpdateAccount) =>
    ipc("otterAccounting:updateAccount", { workspace, id, patch }),
  createCategory: (workspace: string, input: CreateCategory) =>
    ipc("otterAccounting:createCategory", { workspace, input }),
  updateCategory: (workspace: string, id: string, patch: UpdateCategory) =>
    ipc("otterAccounting:updateCategory", { workspace, id, patch }),

  /** `waiting`: Accounting couldn't be reached, and the entry is kept here to send later. */
  addEntry: (workspace: string, input: CreateEntry) =>
    ipc("otterAccounting:addEntry", { workspace, input }),
  waiting: (workspace: string) => ipc("otterAccounting:waiting", { workspace }),
  discardWaiting: (key: string) => ipc("otterAccounting:discardWaiting", { key }),
  amendEntry: (workspace: string, id: string, patch: AmendEntry) =>
    ipc("otterAccounting:amendEntry", { workspace, id, patch }),
  removeEntry: (workspace: string, id: string) =>
    ipc("otterAccounting:removeEntry", { workspace, id }),
  annotate: (workspace: string, ids: string[], set: LayerPatch) =>
    ipc("otterAccounting:annotate", { workspace, ids, set }),

  previewImport: (workspace: string, input: { accountId: string; lines: ImportLine[] }) =>
    ipc("otterAccounting:previewImport", { workspace, input }),
  importLines: (workspace: string, input: ImportRequest) =>
    ipc("otterAccounting:importLines", { workspace, input }),

  proofs: (workspace: string, unmatched = false) =>
    ipc("otterAccounting:proofs", { workspace, unmatched }),
  /** Keeps a file as proof: on `entryId`, or waiting to be matched. */
  addProof: (
    workspace: string,
    file: { name: string; type: string; base64: string },
    entryId?: string,
  ) => ipc("otterAccounting:addProof", { workspace, ...file, entryId }),
  /** An email's attachment (or the email itself) as proof. */
  proofFromMessage: (
    workspace: string,
    from: { accountId: string; messageId: string; attachmentId?: string },
    entryId?: string,
  ) => ipc("otterAccounting:proofFromMessage", { workspace, ...from, entryId }),
  openProof: (workspace: string, id: string, name: string) =>
    ipc("otterAccounting:openProof", { workspace, id, name }),
  removeProof: (workspace: string, id: string) =>
    ipc("otterAccounting:removeProof", { workspace, id }),
  /** What a proof says (its total, day and issuer); null: nothing is known of it. */
  describeProof: (workspace: string, id: string, says: ProofSays | null) =>
    ipc("otterAccounting:describeProof", { workspace, id, says }),
  /** Each waiting proof that has been read, with the one entry it looks to be for. */
  proofMatches: (workspace: string) => ipc("otterAccounting:proofMatches", { workspace }),
  /** Each a proof and the entry it goes on. */
  matchProofs: (workspace: string, pairs: [proof: string, entry: string][]) =>
    ipc("otterAccounting:matchProofs", { workspace, pairs }),

  /** Your own Enable Banking application (one, for every workspace you own), and the redirect URL to register with it. */
  bankApplication: () => ipc("otterAccounting:bankApplication"),
  setBankApplication: (input: SetBankApplication) =>
    ipc("otterAccounting:setBankApplication", { input }),
  /** Ends every connection made with it. */
  removeBankApplication: () => ipc("otterAccounting:removeBankApplication"),
  /** The banks of a country that can be connected. */
  banks: (workspace: string, country: string) =>
    ipc("otterAccounting:banks", { workspace, country }),
  feeds: (workspace: string) => ipc("otterAccounting:feeds", { workspace }),
  /** `url`: where the user gives consent at their bank; null when the connection is already made. */
  connectBank: (workspace: string, input: ConnectBank) =>
    ipc("otterAccounting:connectBank", { workspace, input }),
  syncFeeds: (workspace: string, id?: string) =>
    ipc("otterAccounting:syncFeeds", { workspace, id }),
  disconnectBank: (workspace: string, id: string) =>
    ipc("otterAccounting:disconnectBank", { workspace, id }),

  /** Money owed between the workspace and someone, each with what its entries add up to. */
  tabs: (workspace: string) => ipc("otterAccounting:tabs", { workspace }),
  createTab: (workspace: string, input: CreateTab) =>
    ipc("otterAccounting:createTab", { workspace, input }),
  updateTab: (workspace: string, id: string, patch: UpdateTab) =>
    ipc("otterAccounting:updateTab", { workspace, id, patch }),

  /** What recurs in the ledger, and where it takes each account over the next two months. */
  forecast: (workspace: string) => ipc("otterAccounting:forecast", { workspace }),
  /** `off`: this series isn't one to expect. */
  setRecurring: (workspace: string, id: string, off: boolean) =>
    ipc("otterAccounting:setRecurring", { workspace, id, off }),

  rules: (workspace: string) => ipc("otterAccounting:rules", { workspace }),
  /** What a rule would match in the ledger as it is, before the rule exists. */
  previewRule: (workspace: string, match: RuleMatch) =>
    ipc("otterAccounting:previewRule", { workspace, match }),
  createRule: (workspace: string, input: CreateRule) =>
    ipc("otterAccounting:createRule", { workspace, input }),
  removeRule: (workspace: string, id: string) =>
    ipc("otterAccounting:removeRule", { workspace, id }),

  /** Entries that look like the two sides of one transfer, not yet paired. */
  transfers: (workspace: string) => ipc("otterAccounting:transfers", { workspace }),
  pairTransfers: (workspace: string, pairs: [string, string][]) =>
    ipc("otterAccounting:pairTransfers", { workspace, pairs }),
  unpairTransfer: (workspace: string, id: string) =>
    ipc("otterAccounting:unpairTransfer", { workspace, id }),
  /** Adds an entry's other side by hand in `accountId` (a wallet has no statement) and pairs them. */
  addCounterpart: (workspace: string, id: string, accountId: string) =>
    ipc("otterAccounting:addCounterpart", { workspace, id, accountId }),

  undo: (workspace: string, batch: string) => ipc("otterAccounting:undo", { workspace, batch }),
  /** Saves the file where the user chooses. False: they chose nowhere. */
  exportFile: (workspace: string, query: EntryFilter & { format: ExportFormat }) =>
    ipc("otterAccounting:exportFile", { workspace, query }),
};

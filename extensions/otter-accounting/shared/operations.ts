import type { Calls } from "@otter/contracts/rpc/schema";
import type { Accounting } from "@otter/contracts/rpc/accounting";
import type {
  Account,
  ApiSuccess,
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
  Tab,
  RulePreview,
  TransferSuggestion,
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

export type AccountingCalls = Calls<typeof Accounting>;

import { z } from "zod";

export const API_VERSION = "v1";
export const DEFAULT_API_URL = "https://accounting.otterware.app";

/** A day as the bank states it: no time and no zone. */
export const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** ISO 4217. */
export const currencySchema = z.string().regex(/^[A-Z]{3}$/);
/** Money in its currency's minor unit (cents): an integer, never a fraction. */
export const minorSchema = z.number().int().min(-1e13).max(1e13);
const idSchema = z.string().min(1).max(64);
const nameSchema = z.string().trim().min(1).max(120);

/** Personal and Holding never share a balance, a ledger or an export. */
export const workspaceKindSchema = z.enum(["personal", "holding"]);
export type WorkspaceKind = z.infer<typeof workspaceKindSchema>;

/** A viewer reads; an editor changes the ledger; the owner also changes the workspace itself. */
export const workspaceRoleSchema = z.enum(["owner", "editor", "viewer"]);
export type WorkspaceRole = z.infer<typeof workspaceRoleSchema>;

export const workspaceSchema = z.object({
  id: idSchema,
  name: z.string(),
  kind: workspaceKindSchema,
  currency: currencySchema,
  role: workspaceRoleSchema,
  createdAt: z.string().datetime(),
});
export type Workspace = z.infer<typeof workspaceSchema>;

export const createWorkspaceSchema = z.object({
  name: nameSchema,
  kind: workspaceKindSchema,
  currency: currencySchema.default("EUR"),
});
export type CreateWorkspace = z.input<typeof createWorkspaceSchema>;

export const updateWorkspaceSchema = z.object({ name: nameSchema });

export const accountKindSchema = z.enum(["bank", "savings", "card", "cash"]);
export type AccountKind = z.infer<typeof accountKindSchema>;

export const accountSchema = z.object({
  id: idSchema,
  name: z.string(),
  kind: accountKindSchema,
  currency: currencySchema,
  institution: z.string().nullable(),
  /** An IBAN, or a card's last digits. */
  number: z.string().nullable(),
  /** The balance before the first line the ledger holds. */
  openingMinor: minorSchema,
  archived: z.boolean(),
  balanceMinor: minorSchema,
  entryCount: z.number().int().nonnegative(),
  lastBookedOn: daySchema.nullable(),
});
export type Account = z.infer<typeof accountSchema>;

export const createAccountSchema = z.object({
  name: nameSchema,
  kind: accountKindSchema,
  currency: currencySchema,
  institution: z.string().trim().max(120).nullable().default(null),
  number: z.string().trim().max(64).nullable().default(null),
  openingMinor: minorSchema.default(0),
});
export type CreateAccount = z.input<typeof createAccountSchema>;

export const updateAccountSchema = z
  .object({
    name: nameSchema,
    kind: accountKindSchema,
    institution: z.string().trim().max(120).nullable(),
    number: z.string().trim().max(64).nullable(),
    openingMinor: minorSchema,
    archived: z.boolean(),
  })
  .partial();
export type UpdateAccount = z.infer<typeof updateAccountSchema>;

export const categoryKindSchema = z.enum(["expense", "income", "transfer"]);
export type CategoryKind = z.infer<typeof categoryKindSchema>;

export const categorySchema = z.object({
  id: idSchema,
  parentId: idSchema.nullable(),
  name: z.string(),
  kind: categoryKindSchema,
  archived: z.boolean(),
});
export type Category = z.infer<typeof categorySchema>;

export const createCategorySchema = z.object({
  name: nameSchema,
  kind: categoryKindSchema,
  parentId: idSchema.nullable().default(null),
});
export type CreateCategory = z.input<typeof createCategorySchema>;

export const updateCategorySchema = z
  .object({ name: nameSchema, parentId: idSchema.nullable(), archived: z.boolean() })
  .partial();
export type UpdateCategory = z.infer<typeof updateCategorySchema>;

/**
 * Money owed between the workspace and someone: an employer who pays expenses back, the owner
 * of a holding (contributions and what they take out), a loan. Entries are put on it, and its
 * balance is what they add up to: positive, they owe the workspace; negative, it owes them.
 */
export const tabKindSchema = z.enum(["reimbursement", "owner", "loan", "other"]);
export type TabKind = z.infer<typeof tabKindSchema>;

export const tabSchema = z.object({
  id: idSchema,
  name: z.string(),
  kind: tabKindSchema,
  archived: z.boolean(),
  balances: z.array(z.object({ currency: currencySchema, balanceMinor: minorSchema })),
  entryCount: z.number().int().nonnegative(),
  lastOn: daySchema.nullable(),
});
export type Tab = z.infer<typeof tabSchema>;

export const createTabSchema = z.object({ name: nameSchema, kind: tabKindSchema });
export type CreateTab = z.input<typeof createTabSchema>;

export const updateTabSchema = z
  .object({ name: nameSchema, kind: tabKindSchema, archived: z.boolean() })
  .partial();
export type UpdateTab = z.infer<typeof updateTabSchema>;

/** A part of one line: the parts add up to the line's amount. */
export const splitSchema = z.object({
  categoryId: idSchema.nullable(),
  amountMinor: minorSchema,
  note: z.string().max(500).default(""),
});
export type Split = z.infer<typeof splitSchema>;

export const proofMarkSchema = z.enum(["missing", "not_required"]);
export type ProofMark = z.infer<typeof proofMarkSchema>;
/** The largest file kept as proof. */
export const MAX_PROOF_BYTES = 25 * 1024 * 1024;

export const actorSchema = z.object({ id: z.string(), name: z.string() });
export type Actor = z.infer<typeof actorSchema>;

export const entrySourceSchema = z.enum(["import", "manual"]);
export type EntrySource = z.infer<typeof entrySourceSchema>;

/**
 * A line of the ledger. What the bank said (the day, the amount, its own words) never changes;
 * the merchant, category, splits, note and tags are what someone decided about it, and can.
 */
export const entrySchema = z.object({
  id: idSchema,
  accountId: idSchema,
  bookedOn: daySchema,
  valueOn: daySchema.nullable(),
  amountMinor: minorSchema,
  currency: currencySchema,
  description: z.string(),
  counterparty: z.string().nullable(),
  counterpartyAccount: z.string().nullable(),
  reference: z.string().nullable(),
  source: entrySourceSchema,
  importId: idSchema.nullable(),
  merchant: z.string().nullable(),
  categoryId: idSchema.nullable(),
  splits: z.array(splitSchema),
  note: z.string(),
  tags: z.array(z.string()),
  /**
   * The other side of a transfer between two of the workspace's accounts. The money only
   * moved: neither side is spending or income.
   */
  pairedWith: idSchema.nullable(),
  /** The rule that categorized it, until someone decides otherwise. */
  ruleId: idSchema.nullable(),
  /** The receipts and invoices that prove it: files kept in the workspace. */
  proofIds: z.array(idSchema),
  /** Said of an entry with no proof: it is still owed one, or needs none. */
  proofMark: proofMarkSchema.nullable(),
  /** The tab it is on: money owed, which is then no spending or income to categorize. */
  tabId: idSchema.nullable(),
});
export type Entry = z.infer<typeof entrySchema>;

/**
 * What a proof says, read off it by the user or their agent: its total (never negative), the day
 * on it, and who issued it. It is what a waiting proof is matched to its entry by.
 */
export const proofSaysSchema = z.object({
  amountMinor: z.number().int().positive().max(1e13),
  currency: currencySchema,
  issuedOn: daySchema.nullable().default(null),
  merchant: z.string().trim().min(1).max(200).nullable().default(null),
});
export type ProofSays = z.infer<typeof proofSaysSchema>;

/**
 * A file that proves an entry: a receipt, an invoice, the email that was the receipt. Kept once
 * per workspace by its content (`sha256`): sent again, it is the same proof. `origin` says where
 * it came from, to find it again (a message, a Drive document).
 */
export const proofSchema = z.object({
  id: idSchema,
  name: z.string(),
  contentType: z.string(),
  size: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  addedAt: z.string().datetime(),
  addedBy: actorSchema,
  source: z.enum(["upload", "mail", "drive"]),
  origin: z.record(z.string(), z.string()).nullable(),
  /** How many entries it is attached to: none, and it waits to be matched. */
  entries: z.number().int().nonnegative(),
  /** Null until someone has read it. */
  says: proofSaysSchema.nullable(),
});
export type Proof = z.infer<typeof proofSchema>;

export const describeProofSchema = z.object({ says: proofSaysSchema.nullable() });

/** A waiting proof and the one entry it looks to be for: the same amount, about when it says. */
export const proofMatchSchema = z.object({ proof: proofSchema, entry: entrySchema });
export type ProofMatch = z.infer<typeof proofMatchSchema>;

/** Each a proof and the entry it goes on. */
export const matchProofsSchema = z.object({
  pairs: z
    .array(z.tuple([idSchema, idSchema]))
    .min(1)
    .max(200),
});

/** A proof's description, once its bytes are kept. `entryId`: the entry it's attached to at once. */
export const createProofSchema = z.object({
  name: z.string().trim().min(1).max(255),
  contentType: z.string().max(200),
  size: z.number().int().positive().max(MAX_PROOF_BYTES),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  source: z.enum(["upload", "mail", "drive"]).default("upload"),
  origin: z.record(z.string().max(60), z.string().max(500)).nullable().default(null),
  entryId: idSchema.optional(),
});
export type CreateProof = z.input<typeof createProofSchema>;

/**
 * Which entries a rule is for: those whose bank description or counterparty holds `text`
 * (whatever its case), in one account or direction if given.
 */
export const ruleMatchSchema = z.object({
  text: z.string().trim().min(2).max(200),
  account: idSchema.optional(),
  direction: z.enum(["in", "out"]).optional(),
});
export type RuleMatch = z.infer<typeof ruleMatchSchema>;

/** What a rule decides: a category, a merchant's name, or both. */
export const ruleEffectSchema = z
  .object({
    categoryId: idSchema.nullable().default(null),
    merchant: z.string().trim().min(1).max(200).nullable().default(null),
  })
  .refine((effect) => effect.categoryId !== null || effect.merchant !== null, {
    message: "A rule sets a category or a merchant.",
  });

export const ruleSchema = z.object({
  id: idSchema,
  match: ruleMatchSchema,
  set: z.object({ categoryId: idSchema.nullable(), merchant: z.string().nullable() }),
});
export type Rule = z.infer<typeof ruleSchema>;

/** `applyToPast`: also the entries already in the ledger that have no category yet. */
export const createRuleSchema = z.object({
  match: ruleMatchSchema,
  set: ruleEffectSchema,
  applyToPast: z.boolean().default(false),
});
export type CreateRule = z.input<typeof createRuleSchema>;

/** A rule tried against the ledger before it exists. */
export const rulePreviewSchema = z.object({
  matches: z.number().int().nonnegative(),
  uncategorized: z.number().int().nonnegative(),
  sample: z.array(entrySchema),
});
export type RulePreview = z.infer<typeof rulePreviewSchema>;

/** One step of the ledger's history: what something was, and what it became. */
export const changeSchema = z.object({
  seq: z.number().int().positive(),
  batch: z.string(),
  at: z.string().datetime(),
  actor: actorSchema,
  kind: z.enum([
    "layer",
    "line",
    "import",
    "account",
    "category",
    "rule",
    "proof",
    "recurring",
    "tab",
  ]),
  target: z.string(),
  before: z.unknown().nullable(),
  after: z.unknown().nullable(),
  undoes: z.string().nullable(),
});
export type Change = z.infer<typeof changeSchema>;

/** Everything one request changed: what Undo takes back together. */
export const batchSchema = z.object({
  batch: z.string(),
  at: z.string().datetime(),
  actor: actorSchema,
  summary: z.string(),
  changes: z.number().int().positive(),
  undoes: z.string().nullable(),
  undone: z.boolean(),
});
export type Batch = z.infer<typeof batchSchema>;

export const entryDetailSchema = entrySchema.extend({
  /** The statement's own row, column by column. */
  raw: z.record(z.string(), z.string()).nullable(),
  importName: z.string().nullable(),
  history: z.array(changeSchema),
});
export type EntryDetail = z.infer<typeof entryDetailSchema>;

export const entrySortSchema = z.enum(["newest", "oldest", "highest", "lowest"]);
export type EntrySort = z.infer<typeof entrySortSchema>;

/** `category`: an id (its subcategories too), or "none" for what has no category yet. */
export const entryFilterSchema = z.object({
  account: idSchema.optional(),
  from: daySchema.optional(),
  to: daySchema.optional(),
  min: z.coerce.number().int().optional(),
  max: z.coerce.number().int().optional(),
  direction: z.enum(["in", "out"]).optional(),
  category: z.string().max(64).optional(),
  source: entrySourceSchema.optional(),
  tag: z.string().max(60).optional(),
  /** On this tab. */
  tab: idSchema.optional(),
  transfers: z.enum(["only", "hide"]).optional(),
  /** `attached`: has proof. `missing`: marked as owed one. `none`: has none and nothing said. */
  proof: z.enum(["attached", "missing", "none"]).optional(),
  q: z.string().trim().max(200).optional(),
  sort: entrySortSchema.default("newest"),
});
export type EntryFilter = z.input<typeof entryFilterSchema>;

export const entryQuerySchema = entryFilterSchema.extend({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export type EntryQuery = z.input<typeof entryQuerySchema>;

/** Money in and out leave out transfers between the workspace's accounts, which `transfers` counts. */
export const currencyTotalSchema = z.object({
  currency: currencySchema,
  count: z.number().int().nonnegative(),
  inMinor: minorSchema,
  outMinor: minorSchema,
  transfers: z.number().int().nonnegative(),
});
export type CurrencyTotal = z.infer<typeof currencyTotalSchema>;

export const entryListSchema = z.object({
  data: z.array(entrySchema),
  pagination: z.object({ nextCursor: z.string().nullable() }),
  /** Of everything the filter matches, not only this page. */
  totals: z.array(currencyTotalSchema),
});
export type EntryList = z.infer<typeof entryListSchema>;

export const overviewSchema = z.object({
  accounts: z.array(accountSchema),
  balances: z.array(z.object({ currency: currencySchema, balanceMinor: minorSchema })),
  uncategorized: z.number().int().nonnegative(),
  /** Pairs of entries that look like one transfer, not yet paired. */
  transfersToPair: z.number().int().nonnegative(),
  /** Proofs attached to no entry yet. */
  proofsToMatch: z.number().int().nonnegative(),
});
export type Overview = z.infer<typeof overviewSchema>;

export const cadenceSchema = z.enum(["weekly", "biweekly", "monthly", "quarterly", "yearly"]);
export type Cadence = z.infer<typeof cadenceSchema>;

/**
 * Money that comes or goes on a rhythm, found in the ledger: the same payee in the same account,
 * at even intervals. `amountMinor` is what to expect next (signed); `varies`: it isn't the same
 * each time. `late`: its next one was due and hasn't been seen. `off`: the user said it isn't
 * recurring, and nothing is expected of it. `transferAccountId`: it is money moved to or from
 * this other account of the workspace, neither spending nor income.
 */
export const recurringSchema = z.object({
  id: idSchema,
  accountId: idSchema,
  name: z.string(),
  categoryId: idSchema.nullable(),
  cadence: cadenceSchema,
  amountMinor: minorSchema,
  currency: currencySchema,
  varies: z.boolean(),
  count: z.number().int().positive(),
  lastOn: daySchema,
  lastAmountMinor: minorSchema,
  lastEntryId: idSchema,
  nextOn: daySchema,
  late: z.boolean(),
  off: z.boolean(),
  transferAccountId: idSchema.nullable(),
});
export type Recurring = z.infer<typeof recurringSchema>;

/** One expected entry: a recurring's next occurrence, or one after it. */
export const expectedSchema = z.object({
  recurringId: idSchema,
  accountId: idSchema,
  name: z.string(),
  on: daySchema,
  amountMinor: minorSchema,
  currency: currencySchema,
  late: z.boolean(),
  /** The account's balance once this has happened, and everything expected before it. */
  balanceMinor: minorSchema,
});
export type Expected = z.infer<typeof expectedSchema>;

/**
 * Where an account is headed. `payday`: its next recurring income, and `leftMinor` what is left
 * of today's balance once everything expected before it has gone. `shortOn`: the first day what
 * is expected takes it below zero.
 */
export const accountForecastSchema = z.object({
  accountId: idSchema,
  currency: currencySchema,
  balanceMinor: minorSchema,
  lowestMinor: minorSchema,
  lowestOn: daySchema,
  shortOn: daySchema.nullable(),
  payday: z.object({ on: daySchema, name: z.string(), amountMinor: minorSchema }).nullable(),
  leftMinor: minorSchema.nullable(),
});
export type AccountForecast = z.infer<typeof accountForecastSchema>;

/** This calendar month's recurring money: what has been seen of it, and all that is expected by its end. */
export const monthExpectedSchema = z.object({
  currency: currencySchema,
  seenInMinor: minorSchema,
  seenOutMinor: minorSchema,
  expectedInMinor: minorSchema,
  expectedOutMinor: minorSchema,
});

export const forecastSchema = z.object({
  today: daySchema,
  until: daySchema,
  recurring: z.array(recurringSchema),
  expected: z.array(expectedSchema),
  accounts: z.array(accountForecastSchema),
  month: z.array(monthExpectedSchema),
});
export type Forecast = z.infer<typeof forecastSchema>;

export const forecastQuerySchema = z.object({
  days: z.coerce.number().int().min(7).max(370).default(60),
});
export const setRecurringSchema = z.object({ off: z.boolean() });

/** Money out of one account and the same into another, days apart at most. */
export const transferSuggestionSchema = z.object({ out: entrySchema, in: entrySchema });
export type TransferSuggestion = z.infer<typeof transferSuggestionSchema>;

export const pairTransfersSchema = z.object({
  pairs: z
    .array(z.tuple([idSchema, idSchema]))
    .min(1)
    .max(500),
});

/** The other side of an entry, where its account has no statement to hold it (a wallet). */
export const counterpartSchema = z.object({ entryId: idSchema, accountId: idSchema });

/** A manual entry (cash, mostly). `key` is the device's own: sending it twice adds it once. */
export const createEntrySchema = z.object({
  accountId: idSchema,
  bookedOn: daySchema,
  amountMinor: minorSchema,
  description: z.string().trim().min(1).max(500),
  counterparty: z.string().trim().max(200).nullable().default(null),
  categoryId: idSchema.nullable().default(null),
  note: z.string().max(2000).default(""),
  key: z.string().min(8).max(64),
});
export type CreateEntry = z.input<typeof createEntrySchema>;

/** A manual entry's own facts. A bank's line has none that change. */
export const amendEntrySchema = z
  .object({
    accountId: idSchema,
    bookedOn: daySchema,
    amountMinor: minorSchema,
    description: z.string().trim().min(1).max(500),
    counterparty: z.string().trim().max(200).nullable(),
  })
  .partial();
export type AmendEntry = z.infer<typeof amendEntrySchema>;

export const layerPatchSchema = z
  .object({
    merchant: z.string().trim().max(200).nullable(),
    categoryId: idSchema.nullable(),
    splits: z.array(splitSchema).max(50),
    note: z.string().max(2000),
    tags: z.array(z.string().trim().min(1).max(60)).max(30),
    proofIds: z.array(idSchema).max(50),
    proofMark: proofMarkSchema.nullable(),
    tabId: idSchema.nullable(),
  })
  .partial();
export type LayerPatch = z.input<typeof layerPatchSchema>;

export const annotateSchema = z.object({
  ids: z.array(idSchema).min(1).max(1000),
  set: layerPatchSchema,
});
export type Annotate = z.input<typeof annotateSchema>;

/** A statement's line, read on the device and mapped to the ledger's columns. */
export const importLineSchema = z.object({
  bookedOn: daySchema,
  valueOn: daySchema.nullable().default(null),
  amountMinor: minorSchema,
  description: z.string().max(1000),
  counterparty: z.string().max(200).nullable().default(null),
  counterpartyAccount: z.string().max(64).nullable().default(null),
  reference: z.string().max(200).nullable().default(null),
  /** The bank's own id for the line, where the statement carries one. */
  externalId: z.string().max(200).nullable().default(null),
  raw: z.record(z.string().max(200), z.string().max(2000)).nullable().default(null),
});
export type ImportLine = z.input<typeof importLineSchema>;

/** `feed`: what a bank connection brought, each sync that added lines an import of its own. */
export const IMPORT_FORMATS = ["csv", "xlsx", "coda", "feed"] as const;
export const importFormatSchema = z.enum(IMPORT_FORMATS);
export type ImportFormat = z.infer<typeof importFormatSchema>;

const importLinesSchema = z.array(importLineSchema).min(1).max(20_000);

export const importPreviewRequestSchema = z.object({
  accountId: idSchema,
  lines: importLinesSchema,
});

/** For each line, in order: whether the ledger already holds it. */
export const importPreviewSchema = z.object({
  lines: z.array(z.enum(["new", "duplicate"])),
  new: z.number().int().nonnegative(),
  duplicates: z.number().int().nonnegative(),
});
export type ImportPreview = z.infer<typeof importPreviewSchema>;

/** `key` is the device's own for this import: sending it twice imports once. */
export const importRequestSchema = z.object({
  accountId: idSchema,
  name: z.string().trim().min(1).max(200),
  format: importFormatSchema,
  lines: importLinesSchema,
  key: z.string().min(8).max(64),
});
export type ImportRequest = z.input<typeof importRequestSchema>;

export const importSchema = z.object({
  id: idSchema,
  accountId: idSchema,
  name: z.string(),
  format: importFormatSchema,
  added: z.number().int().nonnegative(),
  duplicates: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  actor: actorSchema,
  undone: z.boolean(),
});
export type Import = z.infer<typeof importSchema>;

/** A bank a connection can be made to, as the provider names it. */
export const bankSchema = z.object({
  name: z.string().min(1).max(200),
  /** ISO 3166, two letters. */
  country: z.string().regex(/^[A-Z]{2}$/),
  logo: z.string().url().nullable().default(null),
});
export type Bank = z.infer<typeof bankSchema>;

/**
 * The workspace's own application with Enable Banking, the licensed service bank connections go
 * through: its owner registers it there and brings its id and key. `redirectUrl` is what they
 * register with it, so a bank sends them back here.
 */
export const bankApplicationSchema = z.object({
  appId: z.string().nullable(),
  redirectUrl: z.string().url(),
});
export type BankApplication = z.infer<typeof bankApplicationSchema>;

/** `privateKey`: the application's, in PEM. Kept sealed, and never sent back. */
export const setBankApplicationSchema = z.object({
  appId: z.string().trim().min(8).max(100),
  privateKey: z.string().trim().min(200).max(10_000),
});
export type SetBankApplication = z.infer<typeof setBankApplicationSchema>;

/** A line the bank shows but hasn't booked: not a fact yet, so not in the ledger. */
export const pendingLineSchema = z.object({
  bookedOn: daySchema.nullable(),
  amountMinor: minorSchema,
  currency: currencySchema,
  description: z.string(),
});
export type PendingLine = z.infer<typeof pendingLineSchema>;

/**
 * A read-only connection from one bank account to one of the ledger's. `expired`: the consent
 * given at the bank has run out, and is given again by reconnecting.
 */
export const feedSchema = z.object({
  id: idSchema,
  accountId: idSchema,
  bank: bankSchema.pick({ name: true, country: true }),
  status: z.enum(["connected", "expired", "failed"]),
  /** Why the last sync failed, in words for the user. */
  error: z.string().nullable(),
  lastSyncedAt: z.string().datetime().nullable(),
  /** The consent's end: the bank asks for it again after this. */
  validUntil: z.string().datetime(),
  /** The earliest day the bank gave lines for. */
  historyFrom: daySchema.nullable(),
  pending: z.array(pendingLineSchema),
});
export type Feed = z.infer<typeof feedSchema>;

/** `accountId`: the ledger account the bank account feeds; absent, one is found by its IBAN or made. */
export const connectBankSchema = z.object({
  bank: bankSchema.pick({ name: true, country: true }),
  accountId: idSchema.optional(),
});
export type ConnectBank = z.infer<typeof connectBankSchema>;

/** `url`: where the user gives consent at their bank. Absent: the connection is already made. */
export const connectBankResponseSchema = z.object({
  url: z.string().url().nullable(),
  feeds: z.array(feedSchema),
});
export type ConnectBankResponse = z.infer<typeof connectBankResponseSchema>;

export const undoSchema = z.object({ batch: z.string().min(1).max(64) });

export const EXPORT_FORMATS = ["csv", "json"] as const;
export const exportFormatSchema = z.enum(EXPORT_FORMATS);
export type ExportFormat = z.infer<typeof exportFormatSchema>;

/** The whole workspace, in a form another tool can read. */
export const workspaceExportSchema = z.object({
  format: z.literal("otter-accounting"),
  version: z.literal(1),
  exportedAt: z.string().datetime(),
  workspace: workspaceSchema.pick({ name: true, kind: true, currency: true }),
  accounts: z.array(accountSchema),
  categories: z.array(categorySchema),
  tabs: z.array(tabSchema),
  entries: z.array(entryDetailSchema.omit({ history: true })),
  changes: z.array(changeSchema),
});
export type WorkspaceExport = z.infer<typeof workspaceExportSchema>;

export const apiErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export type ApiSuccess<T> = { data: T };
/** Undo takes the batch ID. A null batch means nothing changed and there is nothing to undo. */
export type ApiChanged<T> = { data: T; batch: string | null };

/** An Otter Accounting session for the Otter session that asked, until `expiresAt` (ms). */
export const sessionResponseSchema = z.object({
  token: z.string(),
  expiresAt: z.number(),
});

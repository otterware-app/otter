import { recordKey, utcTimestamp, urlString } from "./formats.ts";
import * as G from "effect/SchemaGetter";
import * as Effect from "effect/Effect";
import * as Struct from "effect/Struct";
import * as S from "effect/Schema";

const coercedInteger = S.Unknown.pipe(
  S.decodeTo(S.Int, {
    decode: G.transform((value) => {
      try {
        return Number(value);
      } catch {
        return NaN;
      }
    }),
    encode: G.passthroughSubtype(),
  }),
);
export const API_VERSION = "v1";
export const DEFAULT_API_URL = "https://accounting.otterware.app";

/** A day as the bank states it: no time and no zone. */
export const daySchema = S.String.check(S.isPattern(/^\d{4}-\d{2}-\d{2}$/));
/** ISO 4217. */
export const currencySchema = S.String.check(S.isPattern(/^[A-Z]{3}$/));
/** Money in its currency's minor unit (cents): an integer, never a fraction. */
export const minorSchema = S.Int.check(S.isGreaterThanOrEqualTo(-1e13)).check(
  S.isLessThanOrEqualTo(1e13),
);
const idSchema = S.NonEmptyString.check(S.isMaxLength(64));
const nameSchema = S.Trim.check(S.isBetweenLength(1, 120));

/** Personal and Holding never share a balance, a ledger or an export. */
export const workspaceKindSchema = S.Literals(["personal", "holding"]);
export type WorkspaceKind = typeof workspaceKindSchema.Type;

/** A viewer reads; an editor changes the ledger; the owner also changes the workspace itself. */
export const workspaceRoleSchema = S.Literals(["owner", "editor", "viewer"]);
export type WorkspaceRole = typeof workspaceRoleSchema.Type;

export const workspaceSchema = S.Struct({
  id: idSchema,
  name: S.String,
  kind: workspaceKindSchema,
  currency: currencySchema,
  role: workspaceRoleSchema,
  createdAt: utcTimestamp,
});
export type Workspace = typeof workspaceSchema.Type;

export const createWorkspaceSchema = S.Struct({
  name: nameSchema,
  kind: workspaceKindSchema,
  currency: currencySchema.pipe(S.withDecodingDefault(Effect.succeed("EUR"))),
});
export type CreateWorkspace = typeof createWorkspaceSchema.Encoded;

export const updateWorkspaceSchema = S.Struct({ name: nameSchema });

export const accountKindSchema = S.Literals(["bank", "savings", "card", "cash"]);
export type AccountKind = typeof accountKindSchema.Type;

export const accountSchema = S.Struct({
  id: idSchema,
  name: S.String,
  kind: accountKindSchema,
  currency: currencySchema,
  institution: S.NullOr(S.String),
  /** An IBAN, or a card's last digits. */
  number: S.NullOr(S.String),
  /** The balance before the first line the ledger holds. */
  openingMinor: minorSchema,
  archived: S.Boolean,
  balanceMinor: minorSchema,
  entryCount: S.Natural,
  lastBookedOn: S.NullOr(daySchema),
});
export type Account = typeof accountSchema.Type;

export const createAccountSchema = S.Struct({
  name: nameSchema,
  kind: accountKindSchema,
  currency: currencySchema,
  institution: S.NullOr(S.Trim.check(S.isMaxLength(120))).pipe(
    S.withDecodingDefault(Effect.succeed(null)),
  ),
  number: S.NullOr(S.Trim.check(S.isMaxLength(64))).pipe(
    S.withDecodingDefault(Effect.succeed(null)),
  ),
  openingMinor: minorSchema.pipe(S.withDecodingDefault(Effect.succeed(0))),
});
export type CreateAccount = typeof createAccountSchema.Encoded;

export const updateAccountSchema = S.Struct({
  name: nameSchema,
  kind: accountKindSchema,
  institution: S.NullOr(S.Trim.check(S.isMaxLength(120))),
  number: S.NullOr(S.Trim.check(S.isMaxLength(64))),
  openingMinor: minorSchema,
  archived: S.Boolean,
}).mapFields(Struct.map(S.optional));
export type UpdateAccount = typeof updateAccountSchema.Type;

export const categoryKindSchema = S.Literals(["expense", "income", "transfer"]);
export type CategoryKind = typeof categoryKindSchema.Type;

export const categorySchema = S.Struct({
  id: idSchema,
  parentId: S.NullOr(idSchema),
  name: S.String,
  kind: categoryKindSchema,
  archived: S.Boolean,
});
export type Category = typeof categorySchema.Type;

export const createCategorySchema = S.Struct({
  name: nameSchema,
  kind: categoryKindSchema,
  parentId: S.NullOr(idSchema).pipe(S.withDecodingDefault(Effect.succeed(null))),
});
export type CreateCategory = typeof createCategorySchema.Encoded;

export const updateCategorySchema = S.Struct({
  name: nameSchema,
  parentId: S.NullOr(idSchema),
  archived: S.Boolean,
}).mapFields(Struct.map(S.optional));
export type UpdateCategory = typeof updateCategorySchema.Type;

/**
 * Money owed between the workspace and someone: an employer who pays expenses back, the owner
 * of a holding (contributions and what they take out), a loan. Entries are put on it, and its
 * balance is what they add up to: positive, they owe the workspace; negative, it owes them.
 */
export const tabKindSchema = S.Literals(["reimbursement", "owner", "loan", "other"]);
export type TabKind = typeof tabKindSchema.Type;

export const tabSchema = S.Struct({
  id: idSchema,
  name: S.String,
  kind: tabKindSchema,
  archived: S.Boolean,
  balances: S.mutable(S.Array(S.Struct({ currency: currencySchema, balanceMinor: minorSchema }))),
  entryCount: S.Natural,
  lastOn: S.NullOr(daySchema),
});
export type Tab = typeof tabSchema.Type;

export const createTabSchema = S.Struct({ name: nameSchema, kind: tabKindSchema });
export type CreateTab = typeof createTabSchema.Encoded;

export const updateTabSchema = S.Struct({
  name: nameSchema,
  kind: tabKindSchema,
  archived: S.Boolean,
}).mapFields(Struct.map(S.optional));
export type UpdateTab = typeof updateTabSchema.Type;

/** A part of one line: the parts add up to the line's amount. */
export const splitSchema = S.Struct({
  categoryId: S.NullOr(idSchema),
  amountMinor: minorSchema,
  note: S.String.check(S.isMaxLength(500)).pipe(S.withDecodingDefault(Effect.succeed(""))),
});
export type Split = typeof splitSchema.Type;

export const proofMarkSchema = S.Literals(["missing", "not_required"]);
export type ProofMark = typeof proofMarkSchema.Type;
/** The largest file kept as proof. */
export const MAX_PROOF_BYTES = 25 * 1024 * 1024;

export const actorSchema = S.Struct({ id: S.String, name: S.String });
export type Actor = typeof actorSchema.Type;

export const entrySourceSchema = S.Literals(["import", "manual"]);
export type EntrySource = typeof entrySourceSchema.Type;

/**
 * A line of the ledger. What the bank said (the day, the amount, its own words) never changes;
 * the merchant, category, splits, note and tags are what someone decided about it, and can.
 */
export const entrySchema = S.Struct({
  id: idSchema,
  accountId: idSchema,
  bookedOn: daySchema,
  valueOn: S.NullOr(daySchema),
  amountMinor: minorSchema,
  currency: currencySchema,
  description: S.String,
  counterparty: S.NullOr(S.String),
  counterpartyAccount: S.NullOr(S.String),
  reference: S.NullOr(S.String),
  source: entrySourceSchema,
  importId: S.NullOr(idSchema),
  merchant: S.NullOr(S.String),
  categoryId: S.NullOr(idSchema),
  splits: S.mutable(S.Array(splitSchema)),
  note: S.String,
  tags: S.mutable(S.Array(S.String)),
  /**
   * The other side of a transfer between two of the workspace's accounts. The money only
   * moved: neither side is spending or income.
   */
  pairedWith: S.NullOr(idSchema),
  /** The rule that categorized it, until someone decides otherwise. */
  ruleId: S.NullOr(idSchema),
  /** The receipts and invoices that prove it: files kept in the workspace. */
  proofIds: S.mutable(S.Array(idSchema)),
  /** Said of an entry with no proof: it is still owed one, or needs none. */
  proofMark: S.NullOr(proofMarkSchema),
  /** The tab it is on: money owed, which is then no spending or income to categorize. */
  tabId: S.NullOr(idSchema),
});
export type Entry = typeof entrySchema.Type;

/**
 * What a proof says, read off it by the user or their agent: its total (never negative), the day
 * on it, and who issued it. It is what a waiting proof is matched to its entry by.
 */
export const proofSaysSchema = S.Struct({
  amountMinor: S.Int.check(S.isGreaterThan(0)).check(S.isLessThanOrEqualTo(1e13)),
  currency: currencySchema,
  issuedOn: S.NullOr(daySchema).pipe(S.withDecodingDefault(Effect.succeed(null))),
  merchant: S.NullOr(S.Trim.check(S.isBetweenLength(1, 200))).pipe(
    S.withDecodingDefault(Effect.succeed(null)),
  ),
});
export type ProofSays = typeof proofSaysSchema.Type;

/**
 * A file that proves an entry: a receipt, an invoice, the email that was the receipt. Kept once
 * per workspace by its content (`sha256`): sent again, it is the same proof. `origin` says where
 * it came from, to find it again (a message, a Drive document).
 */
export const proofSchema = S.Struct({
  id: idSchema,
  name: S.String,
  contentType: S.String,
  size: S.Natural,
  sha256: S.String.check(S.isPattern(/^[0-9a-f]{64}$/)),
  addedAt: utcTimestamp,
  addedBy: actorSchema,
  source: S.Literals(["upload", "mail", "drive"]),
  origin: S.NullOr(S.Record(recordKey, S.String)),
  /** How many entries it is attached to: none, and it waits to be matched. */
  entries: S.Natural,
  /** Null until someone has read it. */
  says: S.NullOr(proofSaysSchema),
});
export type Proof = typeof proofSchema.Type;

export const describeProofSchema = S.Struct({ says: S.NullOr(proofSaysSchema) });

/** A waiting proof and the one entry it looks to be for: the same amount, about when it says. */
export const proofMatchSchema = S.Struct({ proof: proofSchema, entry: entrySchema });
export type ProofMatch = typeof proofMatchSchema.Type;

/** Each a proof and the entry it goes on. */
export const matchProofsSchema = S.Struct({
  pairs: S.mutable(S.Array(S.mutable(S.Tuple([idSchema, idSchema])))).check(
    S.isBetweenLength(1, 200),
  ),
});

/** A proof's description, once its bytes are kept. `entryId`: the entry it's attached to at once. */
export const createProofSchema = S.Struct({
  name: S.Trim.check(S.isBetweenLength(1, 255)),
  contentType: S.String.check(S.isMaxLength(200)),
  size: S.Int.check(S.isGreaterThan(0)).check(S.isLessThanOrEqualTo(MAX_PROOF_BYTES)),
  sha256: S.String.check(S.isPattern(/^[0-9a-f]{64}$/)),
  source: S.Literals(["upload", "mail", "drive"]).pipe(
    S.withDecodingDefault(Effect.succeed("upload")),
  ),
  origin: S.NullOr(
    S.Record(recordKey, S.String.check(S.isMaxLength(500))).check(
      S.makeFilter((record) => Object.keys(record).every((key) => key.length <= 60)),
    ),
  ).pipe(S.withDecodingDefault(Effect.succeed(null))),
  entryId: S.optional(idSchema),
});
export type CreateProof = typeof createProofSchema.Encoded;

/**
 * Which entries a rule is for: those whose bank description or counterparty holds `text`
 * (whatever its case), in one account or direction if given.
 */
export const ruleMatchSchema = S.Struct({
  text: S.Trim.check(S.isMinLength(2)).check(S.isMaxLength(200)),
  account: S.optional(idSchema),
  direction: S.optional(S.Literals(["in", "out"])),
});
export type RuleMatch = typeof ruleMatchSchema.Type;

/** What a rule decides: a category, a merchant's name, or both. */
export const ruleEffectSchema = S.Struct({
  categoryId: S.NullOr(idSchema).pipe(S.withDecodingDefault(Effect.succeed(null))),
  merchant: S.NullOr(S.Trim.check(S.isBetweenLength(1, 200))).pipe(
    S.withDecodingDefault(Effect.succeed(null)),
  ),
}).check(
  S.makeFilter((effect) => effect.categoryId !== null || effect.merchant !== null, {
    message: "A rule sets a category or a merchant.",
  }),
);

export const ruleSchema = S.Struct({
  id: idSchema,
  match: ruleMatchSchema,
  set: S.Struct({ categoryId: S.NullOr(idSchema), merchant: S.NullOr(S.String) }),
});
export type Rule = typeof ruleSchema.Type;

/** `applyToPast`: also the entries already in the ledger that have no category yet. */
export const createRuleSchema = S.Struct({
  match: ruleMatchSchema,
  set: ruleEffectSchema,
  applyToPast: S.Boolean.pipe(S.withDecodingDefault(Effect.succeed(false))),
});
export type CreateRule = typeof createRuleSchema.Encoded;

/** A rule tried against the ledger before it exists. */
export const rulePreviewSchema = S.Struct({
  matches: S.Natural,
  uncategorized: S.Natural,
  sample: S.mutable(S.Array(entrySchema)),
});
export type RulePreview = typeof rulePreviewSchema.Type;

/** One step of the ledger's history: what something was, and what it became. */
export const changeSchema = S.Struct({
  seq: S.Int.check(S.isGreaterThan(0)),
  batch: S.String,
  at: utcTimestamp,
  actor: actorSchema,
  kind: S.Literals([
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
  target: S.String,
  before: S.NullOr(S.Unknown),
  after: S.NullOr(S.Unknown),
  undoes: S.NullOr(S.String),
});
export type Change = typeof changeSchema.Type;

/** Everything one request changed: what Undo takes back together. */
export const batchSchema = S.Struct({
  batch: S.String,
  at: utcTimestamp,
  actor: actorSchema,
  summary: S.String,
  changes: S.Int.check(S.isGreaterThan(0)),
  undoes: S.NullOr(S.String),
  undone: S.Boolean,
});
export type Batch = typeof batchSchema.Type;

export const entryDetailSchema = S.Struct({
  ...entrySchema.fields,
  /** The statement's own row, column by column. */
  raw: S.NullOr(S.Record(recordKey, S.String)),
  importName: S.NullOr(S.String),
  history: S.mutable(S.Array(changeSchema)),
});
export type EntryDetail = typeof entryDetailSchema.Type;

export const entrySortSchema = S.Literals(["newest", "oldest", "highest", "lowest"]);
export type EntrySort = typeof entrySortSchema.Type;

/** `category`: an id (its subcategories too), or "none" for what has no category yet. */
export const entryFilterSchema = S.Struct({
  account: S.optional(idSchema),
  from: S.optional(daySchema),
  to: S.optional(daySchema),
  min: S.optional(coercedInteger),
  max: S.optional(coercedInteger),
  direction: S.optional(S.Literals(["in", "out"])),
  category: S.optional(S.String.check(S.isMaxLength(64))),
  source: S.optional(entrySourceSchema),
  tag: S.optional(S.String.check(S.isMaxLength(60))),
  /** On this tab. */
  tab: S.optional(idSchema),
  transfers: S.optional(S.Literals(["only", "hide"])),
  /** `attached`: has proof. `missing`: marked as owed one. `none`: has none and nothing said. */
  proof: S.optional(S.Literals(["attached", "missing", "none"])),
  q: S.optional(S.Trim.check(S.isMaxLength(200))),
  sort: entrySortSchema.pipe(S.withDecodingDefault(Effect.succeed("newest"))),
});
export type EntryFilter = typeof entryFilterSchema.Encoded;

export const entryQuerySchema = S.Struct({
  ...entryFilterSchema.fields,
  cursor: S.optional(S.String.check(S.isMaxLength(200))),
  limit: coercedInteger
    .check(S.isGreaterThanOrEqualTo(1), S.isLessThanOrEqualTo(500))
    .pipe(S.withDecodingDefault(Effect.succeed(100))),
});
export type EntryQuery = typeof entryQuerySchema.Encoded;

/** Money in and out leave out transfers between the workspace's accounts, which `transfers` counts. */
export const currencyTotalSchema = S.Struct({
  currency: currencySchema,
  count: S.Natural,
  inMinor: minorSchema,
  outMinor: minorSchema,
  transfers: S.Natural,
});
export type CurrencyTotal = typeof currencyTotalSchema.Type;

export const entryListSchema = S.Struct({
  data: S.mutable(S.Array(entrySchema)),
  pagination: S.Struct({ nextCursor: S.NullOr(S.String) }),
  /** Of everything the filter matches, not only this page. */
  totals: S.mutable(S.Array(currencyTotalSchema)),
});
export type EntryList = typeof entryListSchema.Type;

export const overviewSchema = S.Struct({
  accounts: S.mutable(S.Array(accountSchema)),
  balances: S.mutable(S.Array(S.Struct({ currency: currencySchema, balanceMinor: minorSchema }))),
  uncategorized: S.Natural,
  /** Pairs of entries that look like one transfer, not yet paired. */
  transfersToPair: S.Natural,
  /** Proofs attached to no entry yet. */
  proofsToMatch: S.Natural,
});
export type Overview = typeof overviewSchema.Type;

export const cadenceSchema = S.Literals(["weekly", "biweekly", "monthly", "quarterly", "yearly"]);
export type Cadence = typeof cadenceSchema.Type;

/**
 * Money that comes or goes on a rhythm, found in the ledger: the same payee in the same account,
 * at even intervals. `amountMinor` is what to expect next (signed); `varies`: it isn't the same
 * each time. `late`: its next one was due and hasn't been seen. `off`: the user said it isn't
 * recurring, and nothing is expected of it. `transferAccountId`: it is money moved to or from
 * this other account of the workspace, neither spending nor income.
 */
export const recurringSchema = S.Struct({
  id: idSchema,
  accountId: idSchema,
  name: S.String,
  categoryId: S.NullOr(idSchema),
  cadence: cadenceSchema,
  amountMinor: minorSchema,
  currency: currencySchema,
  varies: S.Boolean,
  count: S.Int.check(S.isGreaterThan(0)),
  lastOn: daySchema,
  lastAmountMinor: minorSchema,
  lastEntryId: idSchema,
  nextOn: daySchema,
  late: S.Boolean,
  off: S.Boolean,
  transferAccountId: S.NullOr(idSchema),
});
export type Recurring = typeof recurringSchema.Type;

/** One expected entry: a recurring's next occurrence, or one after it. */
export const expectedSchema = S.Struct({
  recurringId: idSchema,
  accountId: idSchema,
  name: S.String,
  on: daySchema,
  amountMinor: minorSchema,
  currency: currencySchema,
  late: S.Boolean,
  /** The account's balance once this has happened, and everything expected before it. */
  balanceMinor: minorSchema,
});
export type Expected = typeof expectedSchema.Type;

/**
 * Where an account is headed. `payday`: its next recurring income, and `leftMinor` what is left
 * of today's balance once everything expected before it has gone. `shortOn`: the first day what
 * is expected takes it below zero.
 */
export const accountForecastSchema = S.Struct({
  accountId: idSchema,
  currency: currencySchema,
  balanceMinor: minorSchema,
  lowestMinor: minorSchema,
  lowestOn: daySchema,
  shortOn: S.NullOr(daySchema),
  payday: S.NullOr(S.Struct({ on: daySchema, name: S.String, amountMinor: minorSchema })),
  leftMinor: S.NullOr(minorSchema),
});
export type AccountForecast = typeof accountForecastSchema.Type;

/** This calendar month's recurring money: what has been seen of it, and all that is expected by its end. */
export const monthExpectedSchema = S.Struct({
  currency: currencySchema,
  seenInMinor: minorSchema,
  seenOutMinor: minorSchema,
  expectedInMinor: minorSchema,
  expectedOutMinor: minorSchema,
});

export const forecastSchema = S.Struct({
  today: daySchema,
  until: daySchema,
  recurring: S.mutable(S.Array(recurringSchema)),
  expected: S.mutable(S.Array(expectedSchema)),
  accounts: S.mutable(S.Array(accountForecastSchema)),
  month: S.mutable(S.Array(monthExpectedSchema)),
});
export type Forecast = typeof forecastSchema.Type;

export const forecastQuerySchema = S.Struct({
  days: coercedInteger
    .check(S.isGreaterThanOrEqualTo(7))
    .check(S.isLessThanOrEqualTo(370))
    .pipe(S.withDecodingDefault(Effect.succeed(60))),
});
export const setRecurringSchema = S.Struct({ off: S.Boolean });

/** Money out of one account and the same into another, days apart at most. */
export const transferSuggestionSchema = S.Struct({ out: entrySchema, in: entrySchema });
export type TransferSuggestion = typeof transferSuggestionSchema.Type;

export const pairTransfersSchema = S.Struct({
  pairs: S.mutable(S.Array(S.mutable(S.Tuple([idSchema, idSchema])))).check(
    S.isBetweenLength(1, 500),
  ),
});

/** The other side of an entry, where its account has no statement to hold it (a wallet). */
export const counterpartSchema = S.Struct({ entryId: idSchema, accountId: idSchema });

/** A manual entry (cash, mostly). `key` is the device's own: sending it twice adds it once. */
export const createEntrySchema = S.Struct({
  accountId: idSchema,
  bookedOn: daySchema,
  amountMinor: minorSchema,
  description: S.Trim.check(S.isBetweenLength(1, 500)),
  counterparty: S.NullOr(S.Trim.check(S.isMaxLength(200))).pipe(
    S.withDecodingDefault(Effect.succeed(null)),
  ),
  categoryId: S.NullOr(idSchema).pipe(S.withDecodingDefault(Effect.succeed(null))),
  note: S.String.check(S.isMaxLength(2000)).pipe(S.withDecodingDefault(Effect.succeed(""))),
  key: S.String.check(S.isMinLength(8)).check(S.isMaxLength(64)),
});
export type CreateEntry = typeof createEntrySchema.Encoded;

/** A manual entry's own facts. A bank's line has none that change. */
export const amendEntrySchema = S.Struct({
  accountId: idSchema,
  bookedOn: daySchema,
  amountMinor: minorSchema,
  description: S.Trim.check(S.isBetweenLength(1, 500)),
  counterparty: S.NullOr(S.Trim.check(S.isMaxLength(200))),
}).mapFields(Struct.map(S.optional));
export type AmendEntry = typeof amendEntrySchema.Type;

export const layerPatchSchema = S.Struct({
  merchant: S.NullOr(S.Trim.check(S.isMaxLength(200))),
  categoryId: S.NullOr(idSchema),
  splits: S.mutable(S.Array(splitSchema)).check(S.isMaxLength(50)),
  note: S.String.check(S.isMaxLength(2000)),
  tags: S.mutable(S.Array(S.Trim.check(S.isBetweenLength(1, 60)))).check(S.isMaxLength(30)),
  proofIds: S.mutable(S.Array(idSchema)).check(S.isMaxLength(50)),
  proofMark: S.NullOr(proofMarkSchema),
  tabId: S.NullOr(idSchema),
}).mapFields(Struct.map(S.optional));
export type LayerPatch = typeof layerPatchSchema.Encoded;

export const annotateSchema = S.Struct({
  ids: S.mutable(S.Array(idSchema)).check(S.isBetweenLength(1, 1000)),
  set: layerPatchSchema,
});
export type Annotate = typeof annotateSchema.Encoded;

/** A statement's line, read on the device and mapped to the ledger's columns. */
export const importLineSchema = S.Struct({
  bookedOn: daySchema,
  valueOn: S.NullOr(daySchema).pipe(S.withDecodingDefault(Effect.succeed(null))),
  amountMinor: minorSchema,
  description: S.String.check(S.isMaxLength(1000)),
  counterparty: S.NullOr(S.String.check(S.isMaxLength(200))).pipe(
    S.withDecodingDefault(Effect.succeed(null)),
  ),
  counterpartyAccount: S.NullOr(S.String.check(S.isMaxLength(64))).pipe(
    S.withDecodingDefault(Effect.succeed(null)),
  ),
  reference: S.NullOr(S.String.check(S.isMaxLength(200))).pipe(
    S.withDecodingDefault(Effect.succeed(null)),
  ),
  /** The bank's own id for the line, where the statement carries one. */
  externalId: S.NullOr(S.String.check(S.isMaxLength(200))).pipe(
    S.withDecodingDefault(Effect.succeed(null)),
  ),
  raw: S.NullOr(
    S.Record(recordKey, S.String.check(S.isMaxLength(2000))).check(
      S.makeFilter((record) => Object.keys(record).every((key) => key.length <= 200)),
    ),
  ).pipe(S.withDecodingDefault(Effect.succeed(null))),
});
export type ImportLine = typeof importLineSchema.Encoded;

/** `feed`: what a bank connection brought, each sync that added lines an import of its own. */
export const IMPORT_FORMATS = ["csv", "xlsx", "coda", "feed"] as const;
export const importFormatSchema = S.Literals(IMPORT_FORMATS);
export type ImportFormat = typeof importFormatSchema.Type;

const importLinesSchema = S.mutable(S.Array(importLineSchema)).check(S.isBetweenLength(1, 20_000));

export const importPreviewRequestSchema = S.Struct({
  accountId: idSchema,
  lines: importLinesSchema,
});

/** For each line, in order: whether the ledger already holds it. */
export const importPreviewSchema = S.Struct({
  lines: S.mutable(S.Array(S.Literals(["new", "duplicate"]))),
  new: S.Natural,
  duplicates: S.Natural,
});
export type ImportPreview = typeof importPreviewSchema.Type;

/** `key` is the device's own for this import: sending it twice imports once. */
export const importRequestSchema = S.Struct({
  accountId: idSchema,
  name: S.Trim.check(S.isBetweenLength(1, 200)),
  format: importFormatSchema,
  lines: importLinesSchema,
  key: S.String.check(S.isMinLength(8)).check(S.isMaxLength(64)),
});
export type ImportRequest = typeof importRequestSchema.Encoded;

export const importSchema = S.Struct({
  id: idSchema,
  accountId: idSchema,
  name: S.String,
  format: importFormatSchema,
  added: S.Natural,
  duplicates: S.Natural,
  createdAt: utcTimestamp,
  actor: actorSchema,
  undone: S.Boolean,
});
export type Import = typeof importSchema.Type;

/** A bank a connection can be made to, as the provider names it. */
export const bankSchema = S.Struct({
  name: S.NonEmptyString.check(S.isMaxLength(200)),
  /** ISO 3166, two letters. */
  country: S.String.check(S.isPattern(/^[A-Z]{2}$/)),
  logo: S.NullOr(urlString).pipe(S.withDecodingDefault(Effect.succeed(null))),
});
export type Bank = typeof bankSchema.Type;

/**
 * The workspace's own application with Enable Banking, the licensed service bank connections go
 * through: its owner registers it there and brings its id and key. `redirectUrl` is what they
 * register with it, so a bank sends them back here.
 */
export const bankApplicationSchema = S.Struct({
  appId: S.NullOr(S.String),
  redirectUrl: urlString,
});
export type BankApplication = typeof bankApplicationSchema.Type;

/** `privateKey`: the application's, in PEM. Kept sealed, and never sent back. */
export const setBankApplicationSchema = S.Struct({
  appId: S.Trim.check(S.isMinLength(8)).check(S.isMaxLength(100)),
  privateKey: S.Trim.check(S.isMinLength(200)).check(S.isMaxLength(10_000)),
});
export type SetBankApplication = typeof setBankApplicationSchema.Type;

/** A line the bank shows but hasn't booked: not a fact yet, so not in the ledger. */
export const pendingLineSchema = S.Struct({
  bookedOn: S.NullOr(daySchema),
  amountMinor: minorSchema,
  currency: currencySchema,
  description: S.String,
});
export type PendingLine = typeof pendingLineSchema.Type;

/**
 * A read-only connection from one bank account to one of the ledger's. `expired`: the consent
 * given at the bank has run out, and is given again by reconnecting.
 */
export const feedSchema = S.Struct({
  id: idSchema,
  accountId: idSchema,
  bank: bankSchema.mapFields(Struct.pick(["name", "country"])),
  status: S.Literals(["connected", "expired", "failed"]),
  /** Why the last sync failed, in words for the user. */
  error: S.NullOr(S.String),
  lastSyncedAt: S.NullOr(utcTimestamp),
  /** The consent's end: the bank asks for it again after this. */
  validUntil: utcTimestamp,
  /** The earliest day the bank gave lines for. */
  historyFrom: S.NullOr(daySchema),
  pending: S.mutable(S.Array(pendingLineSchema)),
});
export type Feed = typeof feedSchema.Type;

/** `accountId`: the ledger account the bank account feeds; absent, one is found by its IBAN or made. */
export const connectBankSchema = S.Struct({
  bank: bankSchema.mapFields(Struct.pick(["name", "country"])),
  accountId: S.optional(idSchema),
});
export type ConnectBank = typeof connectBankSchema.Type;

/** `url`: where the user gives consent at their bank. Absent: the connection is already made. */
export const connectBankResponseSchema = S.Struct({
  url: S.NullOr(urlString),
  feeds: S.mutable(S.Array(feedSchema)),
});
export type ConnectBankResponse = typeof connectBankResponseSchema.Type;

export const undoSchema = S.Struct({ batch: S.NonEmptyString.check(S.isMaxLength(64)) });

export const EXPORT_FORMATS = ["csv", "json"] as const;
export const exportFormatSchema = S.Literals(EXPORT_FORMATS);
export type ExportFormat = typeof exportFormatSchema.Type;

/** The whole workspace, in a form another tool can read. */
export const workspaceExportSchema = S.Struct({
  format: S.Literal("otter-accounting"),
  version: S.Literal(1),
  exportedAt: utcTimestamp,
  workspace: workspaceSchema.mapFields(Struct.pick(["name", "kind", "currency"])),
  accounts: S.mutable(S.Array(accountSchema)),
  categories: S.mutable(S.Array(categorySchema)),
  tabs: S.mutable(S.Array(tabSchema)),
  entries: S.mutable(S.Array(entryDetailSchema.mapFields(Struct.omit(["history"])))),
  changes: S.mutable(S.Array(changeSchema)),
});
export type WorkspaceExport = typeof workspaceExportSchema.Type;

export const apiErrorSchema = S.Struct({
  error: S.Struct({ code: S.String, message: S.String }),
});
export type ApiError = typeof apiErrorSchema.Type;

export type ApiSuccess<T> = { data: T };
/** Undo takes the batch ID. A null batch means nothing changed and there is nothing to undo. */
export type ApiChanged<T> = { data: T; batch: string | null };

/** An Otter Accounting session for the Otter session that asked, until `expiresAt` (ms). */
export const sessionResponseSchema = S.Struct({
  token: S.String,
  expiresAt: S.Finite,
});

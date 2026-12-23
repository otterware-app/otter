import { isSqlError } from "effect/sql/SqlError";
import { SqlClient } from "effect/sql/SqlClient";
import * as S from "effect/Schema";
import * as Struct from "effect/Struct";
import { readableItems } from "@otter/shared/schema";
import { recordKey } from "@otter/contracts/formats";
import * as Effect from "effect/Effect";
import {
  API_VERSION,
  DEFAULT_API_URL,
  createWorkspaceSchema,
  workspaceSchema,
  entryQuerySchema,
  importLineSchema,
  updateWorkspaceSchema,
  type Actor,
  type ApiError,
  type ImportLine,
  type Workspace,
} from "@otter/contracts/accounting";
import {
  acceptBankApplication,
  endFeeds,
  handleFeedRequest,
  handleLedgerRequest,
  openLedger,
  type BankHost,
  type BankProvider,
  type StoredBankApplication,
  migrate,
} from "@otter/ledger";
import {
  getOtterUser,
  makeSqlClient,
  logger,
  sha256Hex,
  utf8Decode,
  utf8Encode,
  type Platform,
} from "@otter/core/extension-kit";

const FILE = "demo-accounting.json";
const STATE_VERSION = 5;
const LATENCY_MS = 30;
const DAY = 86_400_000;
const ROBIN = { id: "demo-user", name: "Robin Otter" };

const listed = S.StructWithRest(
  S.Struct({
    ...workspaceSchema.mapFields(Struct.omit(["role"])).fields,
    name: S.mutableKey(S.String),
    n: S.Int,
  }),
  [S.Record(recordKey, S.Unknown)],
);
type Listed = typeof listed.Type;
const proofFile = (workspace: Listed, sha256: string) =>
  `demo-accounting-proof/${workspace.n}-${sha256}`;
const savedState = S.StructWithRest(
  S.Struct({
    version: S.Int,
    next: S.mutableKey(S.Int),
    workspaces: S.mutableKey(readableItems(listed)),
    application: S.mutableKey(S.optional(S.String)),
  }),
  [S.Record(recordKey, S.Unknown)],
);
type State = typeof savedState.Type;
const readBody = S.decodeUnknownSync(S.fromJsonString(S.Unknown));
const readState = S.decodeUnknownSync(S.fromJsonString(savedState));
const readLine = S.decodeUnknownSync(importLineSchema);
const readQuery = S.decodeUnknownSync(entryQuerySchema);
const readCreate = S.decodeUnknownResult(createWorkspaceSchema);
const readUpdate = S.decodeUnknownResult(updateWorkspaceSchema);
type Host = Pick<Platform, "files" | "database">;
type Store = {
  platform: Host;
  ledgers: Map<number, Ledger>;
  state?: State;
};

const tables = (n: number) => `fake_ledger_${n}_`;

function makeLedger(platform: Host, n: number) {
  const db = platform.database();
  const named = (query: string) => query.replaceAll("ledger_", tables(n));
  const client = makeSqlClient({
    prepare: (query) => db.prepare(named(query)),
    exec: (query) => db.exec(named(query)),
  });
  const provide = Effect.provideService(SqlClient, client);
  const run = <A, E>(effect: Effect.Effect<A, E, SqlClient>) => Effect.runSync(provide(effect));
  run(migrate);
  return { ...openLedger(), provide, run };
}
type Ledger = ReturnType<typeof makeLedger>;
function ledgerOf({ platform, ledgers }: Store, n: number) {
  let ledger = ledgers.get(n);
  if (!ledger) ledgers.set(n, (ledger = makeLedger(platform, n)));
  return ledger;
}
const tableNames = S.decodeUnknownSync(S.Array(S.Struct({ name: S.String })));
function dropTables(platform: Host, prefix: string) {
  const sql = makeSqlClient(platform.database());
  const pattern = prefix.replaceAll("_", "\\_") + "%";
  Effect.runSync(
    sql.withTransaction(
      Effect.gen(function* () {
        const found = tableNames(
          yield* sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE ${pattern} ESCAPE '\\'`,
        );
        for (const { name } of found) yield* sql`DROP TABLE IF EXISTS ${sql(name)}`;
      }),
    ),
  );
}

const save = ({ platform, state }: Store) => platform.files.write(FILE, JSON.stringify(state));

async function load(store: Store): Promise<State> {
  if (store.state) return store.state;
  const { platform } = store;
  const bytes = await platform.files.read(FILE);
  const saved = bytes ? readState(utf8Decode(bytes)) : null;
  if (saved?.version === STATE_VERSION) return (store.state = saved);
  dropTables(platform, "fake_ledger_");
  const createdAt = new Date(Date.now() - 200 * DAY).toISOString();
  store.state = {
    version: STATE_VERSION,
    next: 3,
    workspaces: [
      { n: 1, id: "ws-personal", name: "Personal", kind: "personal", currency: "EUR", createdAt },
      { n: 2, id: "ws-holding", name: "Holding", kind: "holding", currency: "EUR", createdAt },
    ],
  };
  seedPersonal(ledgerOf(store, 1), Date.now());
  seedHolding(ledgerOf(store, 2), Date.now());
  await seedReceipts(platform.files, store.state.workspaces[0]!, ledgerOf(store, 1));
  await save(store);
  return store.state;
}

function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

type Seeded = ImportLine & { amountMinor: number };

function importMonthly(ledger: Ledger, accountId: string, bank: string, lines: Seeded[]): void {
  const months = new Map<string, Seeded[]>();
  for (const line of lines.sort((a, b) => (a.bookedOn < b.bookedOn ? -1 : 1))) {
    const month = line.bookedOn.slice(0, 7);
    months.set(month, [...(months.get(month) ?? []), line]);
  }
  for (const [month, of] of months)
    ledger.run(
      ledger.importLines(ROBIN, {
        accountId,
        name: `${bank}-${month}.csv`,
        format: "csv",
        lines: of.map((line) => readLine(line)),
        key: `seed-${bank}-${month}`,
      }),
    );
}

function onTab(
  ledger: Ledger,
  tab: { name: string; kind: "reimbursement" | "owner" | "loan" | "other" },
  queries: readonly string[],
): void {
  const { id } = ledger.run(ledger.createTab(ROBIN, tab)).data;
  const ids = queries.flatMap((q) =>
    ledger.run(ledger.entries(readQuery({ q, limit: 500 }))).data.map((e) => e.id),
  );
  if (ids.length) ledger.run(ledger.annotate(ROBIN, { ids, set: { tabId: id } }));
}

function categorize(
  ledger: Ledger,
  until: string,
  rules: readonly (readonly [q: string, category: string, merchant?: string])[],
): void {
  const categories = ledger.run(ledger.categories());
  for (const [q, category, merchant] of rules) {
    const ids = ledger
      .run(ledger.entries(readQuery({ q, to: until, limit: 500 })))
      .data.map((e) => e.id);
    if (!ids.length) continue;
    ledger.run(
      ledger.annotate(ROBIN, {
        ids,
        set: {
          categoryId: categories.find((c) => c.name === category)!.id,
          ...(merchant ? { merchant } : {}),
        },
      }),
    );
  }
}

function seedPersonal(ledger: Ledger, now: number): void {
  ledger.run(ledger.seed("personal"));
  const account = (
    name: string,
    kind: "bank" | "savings" | "card" | "cash",
    institution: string | null,
    number: string | null,
    openingMinor: number,
  ) =>
    ledger.run(
      ledger.createAccount(ROBIN, {
        name,
        kind,
        currency: "EUR",
        institution,
        number,
        openingMinor,
      }),
    ).data.id;
  const main = account("Main account", "bank", "N26", "DE89 1001 1001 2625 4521 07", 2_412_55);
  const savings = account("Savings", "savings", "Belfius", "BE68 0630 1234 5634", 8_500_00);
  const card = account("Revolut", "card", "Revolut", "•••• 4417", 120_00);
  const wallet = account("Wallet", "cash", null, null, 35_00);

  const rand = random(7);
  const between = (low: number, high: number) => Math.round(low + rand() * (high - low));
  const pick = <T>(list: readonly T[]) => list[Math.floor(rand() * list.length)]!;
  const mainLines: Seeded[] = [];
  const savingsLines: Seeded[] = [];
  const cardLines: Seeded[] = [];
  const cash: {
    day: string;
    amountMinor: number;
    description: string;
    category: string | null;
  }[] = [];
  const me = { counterparty: "Robin Otter" };

  for (let ms = now - 182 * DAY; ms <= now - DAY; ms += DAY) {
    const date = new Date(ms);
    const day = iso(ms);
    const of = date.getUTCDate();
    const month = MONTHS[date.getUTCMonth()]!;
    const line = (amountMinor: number, description: string, more: Partial<Seeded> = {}) =>
      mainLines.push({ bookedOn: day, amountMinor, description, ...more });

    if (of === 25)
      line(3_450_00, `ACME NV SALARY ${month.toUpperCase()}`, {
        counterparty: "Acme NV",
        counterpartyAccount: "BE71 0961 2345 6769",
        reference: `SALARY ${day.slice(0, 7)}`,
      });
    if (of === 1)
      line(-1_150_00, `Rent ${month} Rue du Marché 12`, {
        counterparty: "Immo Dubois SRL",
        counterpartyAccount: "BE43 0689 9999 9501",
        reference: "+++202/4418/11932+++",
      });
    if (of === 2) {
      line(-300_00, "Transfer to savings", me);
      savingsLines.push({
        bookedOn: day,
        amountMinor: 300_00,
        description: "From main account",
        ...me,
      });
    }
    if (of === 3) line(-between(72_00, 118_00), "ENGIE ELECTRABEL DOMICILIATION 7700123456");
    if (of === 5) line(-54_99, "PROXIMUS SA DOMICILIATION INTERNET+MOBILE");
    if (of === 8) line(-11_99, "SPOTIFY P2E4F1 STOCKHOLM");
    if (of === 12) line(-15_99, "NETFLIX.COM AMSTERDAM");
    if (of === 15) line(-2_99, "APPLE.COM/BILL ITUNES.COM");
    if (of === 18 && date.getUTCMonth() % 3 === 0)
      line(-245_00, "AG INSURANCE HOME POLICY 0044812");
    if (of === 20 && date.getUTCMonth() % 2 === 0)
      line(between(40_00, 260_00), "ACME NV EXPENSES", {
        counterparty: "Acme NV",
        reference: `EXP-${day.slice(0, 7)}`,
      });
    if (of === 6 || of === 21) {
      line(-50_00, "ATM WITHDRAWAL BELFIUS FLAGEY");
      cash.push({ day, amountMinor: 50_00, description: "From the ATM", category: null });
    }

    if (rand() < 0.36)
      line(
        -between(14_00, 96_00),
        pick([
          "DELHAIZE IXELLES",
          "COLRUYT ETTERBEEK",
          "CARREFOUR EXPRESS FLAGEY",
          "BIO-PLANET UCCLE",
        ]),
      );
    if (rand() < 0.24) {
      const coffee = pick(["OR COFFEE BRUSSELS", "KAFFABAR FLAGEY"]);
      const price = -between(2_80, 4_90);
      line(price, coffee);
      if (rand() < 0.2) line(price, coffee);
    }
    if (rand() < 0.11)
      line(-between(18_00, 74_00), pick(["CHEZ LEON BRUXELLES", "KNEES TO CHIN", "LA MERIDIANA"]));
    if (rand() < 0.2) line(-2_60, "STIB-MIVB BRUXELLES");
    if (rand() < 0.03) line(-between(12_00, 34_00), "SNCB INTERNET BRUXELLES");
    if (rand() < 0.05)
      line(-between(15_00, 160_00), pick(["BOL.COM", "DECATHLON EVERE", "IKEA ANDERLECHT"]));
    if (rand() < 0.03) line(-between(6_00, 38_00), "PHARMACIE DU CHATELAIN");
    if (rand() < 0.07)
      cardLines.push({
        bookedOn: day,
        amountMinor: -between(8_00, 62_00),
        description: pick(["UBER *TRIP", "DELIVEROO", "AIRBNB * HMXK2", "CINEMA GALERIES"]),
      });
    if (of === 10) {
      line(-100_00, "Top-up Revolut", me);
      cardLines.push({ bookedOn: day, amountMinor: 100_00, description: "Top-up from N26", ...me });
    }
    if (rand() < 0.12)
      cash.push({
        day,
        amountMinor: -between(2_00, 18_00),
        ...pick([
          { description: "Market vegetables", category: "Groceries" },
          { description: "Bakery", category: "Groceries" },
          { description: "Drinks with Sam", category: "Going out" },
          { description: "Flea market", category: "Shopping" },
        ]),
      });
  }

  mainLines.push(
    { bookedOn: iso(now - 31 * DAY), amountMinor: -96_40, description: "THALYS PARIS-BRUXELLES" },
    {
      bookedOn: iso(now - 19 * DAY),
      amountMinor: 96_40,
      description: "ACME NV TRAVEL REFUND",
      counterparty: "Acme NV",
    },
    { bookedOn: iso(now - 12 * DAY), amountMinor: -184_60, description: "THALYS PARIS-BRUXELLES" },
    { bookedOn: iso(now - 11 * DAY), amountMinor: -212_00, description: "HOTEL IBIS PARIS BERCY" },
  );
  importMonthly(ledger, main, "n26", mainLines);
  importMonthly(ledger, savings, "belfius-savings", savingsLines);
  importMonthly(ledger, card, "revolut", cardLines);
  const categories = ledger.run(ledger.categories());
  cash.forEach((entry, i) =>
    ledger.run(
      ledger.createEntry(ROBIN, {
        accountId: wallet,
        bookedOn: entry.day,
        amountMinor: entry.amountMinor,
        description: entry.description,
        counterparty: null,
        categoryId: categories.find((c) => c.name === entry.category)?.id ?? null,
        note: "",
        key: `seed-cash-${i}`,
      }),
    ),
  );
  categorize(ledger, iso(now - 9 * DAY), [
    ["acme nv salary", "Salary", "Acme"],
    ["acme nv expenses", "Reimbursements", "Acme"],
    ["rent rue du marché", "Rent", "Immo Dubois"],
    ["engie", "Utilities", "Engie"],
    ["proximus", "Internet & phone", "Proximus"],
    ["spotify", "Subscriptions", "Spotify"],
    ["netflix", "Subscriptions", "Netflix"],
    ["apple.com/bill", "Subscriptions", "iCloud"],
    ["ag insurance", "Insurance", "AG Insurance"],
    ["delhaize", "Groceries", "Delhaize"],
    ["colruyt", "Groceries", "Colruyt"],
    ["carrefour", "Groceries", "Carrefour"],
    ["bio-planet", "Groceries", "Bio-Planet"],
    ["or coffee", "Restaurants & cafés", "OR Coffee"],
    ["kaffabar", "Restaurants & cafés", "Kaffabar"],
    ["chez leon", "Restaurants & cafés", "Chez Léon"],
    ["knees to chin", "Restaurants & cafés", "Knees to Chin"],
    ["la meridiana", "Restaurants & cafés", "La Meridiana"],
    ["deliveroo", "Restaurants & cafés", "Deliveroo"],
    ["stib-mivb", "Public transport", "STIB"],
    ["sncb", "Public transport", "SNCB"],
    ["uber", "Taxi", "Uber"],
    ["bol.com", "Shopping", "bol.com"],
    ["decathlon", "Shopping", "Decathlon"],
    ["ikea", "Household", "IKEA"],
    ["pharmacie", "Health", "Pharmacie du Châtelain"],
    ["airbnb", "Travel", "Airbnb"],
    ["cinema galeries", "Going out", "Cinéma Galeries"],
  ]);
  for (const [text, category, merchant] of [
    ["delhaize", "Groceries", "Delhaize"],
    ["colruyt", "Groceries", "Colruyt"],
    ["stib-mivb", "Public transport", "STIB"],
    ["spotify", "Subscriptions", "Spotify"],
    ["netflix", "Subscriptions", "Netflix"],
    ["acme nv salary", "Salary", "Acme"],
  ] as const)
    ledger.run(
      ledger.createRule(ROBIN, {
        match: { text },
        set: { categoryId: categories.find((c) => c.name === category)!.id, merchant },
        applyToPast: true,
      }),
    );
  onTab(ledger, { name: "Acme", kind: "reimbursement" }, ["thalys", "hotel ibis", "travel refund"]);
  const settled = iso(now - 16 * DAY);
  ledger.run(
    ledger.pairTransfers(
      ROBIN,
      ledger
        .run(ledger.suggestedTransfers())
        .filter((t) => t.out.bookedOn <= settled)
        .map((t) => [t.out.id, t.in.id]),
    ),
  );
}

async function seedReceipts(
  files: Platform["files"],
  workspace: Listed,
  ledger: Ledger,
): Promise<void> {
  const latest = (q: string) => ledger.run(ledger.entries(readQuery({ q, limit: 1 }))).data[0];
  for (const [q, merchant, read] of [
    ["decathlon", "Decathlon", true],
    ["chez leon", "Chez Léon", false],
  ] as const) {
    const entry = latest(q);
    if (!entry) continue;
    const total = (Math.abs(entry.amountMinor) / 100).toFixed(2);
    const bytes = utf8Encode(
      `<!doctype html><meta charset="utf-8"><title>${merchant}</title><h1>${merchant}</h1><p>Receipt of ${entry.bookedOn}</p><p>Total paid: € ${total}</p>`,
    );
    const sha256 = await Effect.runPromise(sha256Hex(bytes));
    await files.write(proofFile(workspace, sha256), bytes);
    const { data } = ledger.run(
      ledger.addProof(ROBIN, {
        name: `${merchant} receipt.html`,
        contentType: "text/html",
        size: bytes.length,
        sha256,
        source: "mail",
        origin: { subject: `Your receipt from ${merchant}` },
      }),
    );
    if (read)
      ledger.run(
        ledger.describeProof(ROBIN, data.id, {
          amountMinor: Math.abs(entry.amountMinor),
          currency: entry.currency,
          issuedOn: entry.bookedOn,
          merchant,
        }),
      );
  }
}

function seedHolding(ledger: Ledger, now: number): void {
  ledger.run(ledger.seed("holding"));
  const kbc = ledger.run(
    ledger.createAccount(ROBIN, {
      name: "Business account",
      kind: "bank",
      currency: "EUR",
      institution: "KBC",
      number: "BE39 7350 1234 5619",
      openingMinor: 48_200_00,
    }),
  ).data.id;
  const lines: Seeded[] = [];
  for (let ms = now - 182 * DAY; ms <= now - DAY; ms += DAY) {
    const date = new Date(ms);
    const day = iso(ms);
    const of = date.getUTCDate();
    const quarter = date.getUTCMonth() % 3 === 0;
    const line = (amountMinor: number, description: string, more: Partial<Seeded> = {}) =>
      lines.push({ bookedOn: day, amountMinor, description, ...more });
    if (of === 1) line(-15_12, "KBC BUSINESS PACK MONTHLY FEE");
    if (of === 4)
      line(2_500_00, `INVOICE ${day.slice(0, 7)}-01 MANAGEMENT FEE`, {
        counterparty: "Acme NV",
        counterpartyAccount: "BE71 0961 2345 6769",
        reference: `${day.slice(0, 7)}-01`,
      });
    if (of === 14) line(-49_00, "GOOGLE WORKSPACE IRELAND");
    if (of === 9 && quarter)
      line(-363_00, "FIDUCIAIRE LAMBERT HONORAIRES", { counterparty: "Fiduciaire Lambert" });
    if (of === 20 && quarter)
      line(-625_00, "SPF FINANCES TVA", { reference: "+++310/0456/78912+++" });
    if (of === 10 && date.getUTCMonth() % 6 === 3)
      line(-1_500_00, "SPF FINANCES VERSEMENT ANTICIPE VA1");
    if (of === 28 && date.getUTCMonth() % 6 === 5)
      line(7_500_00, "DIVIDEND ACME NV", { counterparty: "Acme NV" });
    if (of === 16 && date.getUTCMonth() % 6 === 1)
      line(10_000_00, "CAPITAL CONTRIBUTION", { counterparty: "Robin Otter" });
    if (of === 22 && date.getUTCMonth() % 3 === 1)
      line(-2_000_00, "ADVANCE ROBIN OTTER", { counterparty: "Robin Otter" });
  }
  importMonthly(ledger, kbc, "kbc", lines);
  categorize(ledger, iso(now - 20 * DAY), [
    ["business pack", "Bank fees", "KBC"],
    ["management fee", "Management fees", "Acme"],
    ["google workspace", "Software", "Google Workspace"],
    ["fiduciaire lambert", "Accounting & legal", "Fiduciaire Lambert"],
    ["tva", "VAT"],
    ["versement anticipe", "Corporate tax"],
    ["dividend", "Dividends", "Acme"],
    ["capital contribution", "Contributions"],
  ]);
  onTab(ledger, { name: "Robin's current account", kind: "owner" }, ["advance robin otter"]);
}

async function proofBytes(
  store: Store,
  actor: Actor,
  workspace: Listed,
  method: string,
  path: string[],
  url: URL,
  headers: Headers,
  sent: unknown,
): Promise<Response | null> {
  const ledger = ledgerOf(store, workspace.n);
  const ask = (asked: { method: string; path: string[]; body?: unknown }) =>
    ledger.run(
      handleLedgerRequest(ledger, {
        query: new URLSearchParams(),
        body: undefined,
        ...asked,
        actor,
        role: "owner",
        workspace,
      }),
    );
  if (method === "POST" && path.length === 1 && sent instanceof Uint8Array) {
    const sha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", sent as BufferSource))]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    await store.platform.files.write(proofFile(workspace, sha256), sent);
    const origin = url.searchParams.get("origin");
    const answered = ask({
      method,
      path,
      body: {
        name: url.searchParams.get("name"),
        contentType: headers.get("content-type") ?? "application/octet-stream",
        size: sent.length,
        sha256,
        source: url.searchParams.get("source") ?? undefined,
        origin: origin ? (JSON.parse(origin) as unknown) : null,
        entryId: url.searchParams.get("entry") ?? undefined,
      },
    });
    return "file" in answered ? null : json(answered.body, answered.status);
  }
  if (method === "GET" && path[2] === "content") {
    const answered = ask({ method, path: path.slice(0, 2) });
    if ("file" in answered || answered.status !== 200)
      return fail(404, "not_found", "No such proof.");
    const proof = (answered.body as { data: { sha256: string; contentType: string } }).data;
    const bytes = await store.platform.files.read(proofFile(workspace, proof.sha256));
    return bytes
      ? new Response(bytes as BodyInit, { headers: { "content-type": proof.contentType } })
      : fail(404, "not_found", "That proof's file is gone.");
  }
  return null;
}

const BANKS: Record<string, readonly string[]> = {
  BE: ["Belfius", "KBC", "BNP Paribas Fortis", "ING Belgium", "Argenta"],
  DE: ["N26", "Deutsche Bank", "Commerzbank", "ING Germany"],
  LT: ["Revolut"],
  NL: ["ING", "ABN AMRO", "Rabobank", "bunq"],
  FR: ["BNP Paribas", "Crédit Agricole", "Boursorama"],
  LU: ["BGL BNP Paribas", "Spuerkeess"],
};
const IBANS: Record<string, string> = {
  N26: "DE89 1001 1001 2625 4521 07",
  Belfius: "BE68 0630 1234 5634",
  KBC: "BE39 7350 1234 5619",
};

const madeUpBank: BankProvider = {
  banks: (country) =>
    Effect.succeed((BANKS[country] ?? []).map((name) => ({ name, country, logo: null }))),
  startConsent: ({ bank }) => Effect.succeed({ code: bank.name }),
  finishConsent: (bank) =>
    Effect.sync(() => ({
      session: `made-up-${bank}`,
      validUntil: Date.now() + 90 * DAY,
      accounts: [
        {
          uid: bank,
          hash: `made-up-${bank}`,
          iban: IBANS[bank] ?? null,
          name: `${bank} account`,
          currency: "EUR",
          kind: "bank" as const,
        },
      ],
    })),
  lines: ({ account }) =>
    Effect.sync(() => {
      const today = iso(Date.now());
      const rand = random([...`${account}${today}`].reduce((sum, c) => sum + c.charCodeAt(0), 0));
      const amount = () => -Math.round(300 + rand() * 4200);
      const shops = ["DELHAIZE IXELLES", "OR COFFEE BRUSSELS", "STIB-MIVB BRUXELLES", "BOL.COM"];
      return {
        booked: [0, 1].map((i) => ({
          bookedOn: today,
          amountMinor: amount(),
          description: shops[Math.floor(rand() * shops.length)]!,
          externalId: `made-up-${account}-${today}-${i}`,
        })),
        pending: [
          {
            bookedOn: today,
            amountMinor: amount(),
            currency: "EUR",
            description: "Card payment, pending",
          },
        ],
      };
    }),
  endConsent: () => Effect.void,
};

const applicationOf = (s: State, owner: string): StoredBankApplication | null =>
  s.application ? { appId: s.application, sealedKey: "made-up", owner } : null;

const madeUpHost: BankHost = {
  redirectUrl: `${DEFAULT_API_URL}/api/feeds/callback`,
  seal: () => Effect.succeed("made-up"),
  provider: () => Effect.succeed(madeUpBank),
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const fail = (status: number, code: string, message: string) =>
  json({ error: { code, message } } satisfies ApiError, status);

async function answer(
  store: Store,
  url: URL,
  method: string,
  headers: Headers,
  sent: unknown,
): Promise<Response> {
  const text =
    sent instanceof Uint8Array &&
    headers.get("content-type") === "application/json" &&
    !url.pathname.endsWith("/proofs")
      ? utf8Decode(sent)
      : sent;
  const body = typeof text === "string" ? readBody(text) : undefined;
  const user = getOtterUser();
  if (!user || !headers.get("authorization")) return fail(401, "unauthorized", "Not signed in.");
  const actor = { id: user.id, name: user.name ?? user.email };
  if (url.pathname === `/api/${API_VERSION}/bank`) {
    const s = await load(store);
    if (method === "PUT")
      try {
        s.application = (
          await Effect.runPromise(acceptBankApplication(madeUpHost, user.id, body))
        ).appId;
      } catch (error) {
        return fail(400, "invalid", error instanceof Error ? error.message : "Invalid request.");
      }
    if (method === "DELETE") {
      const kept = applicationOf(s, user.id);
      if (kept)
        for (const w of s.workspaces) {
          const ledger = ledgerOf(store, w.n);
          await Effect.runPromise(ledger.provide(endFeeds(ledger, madeUpHost, kept)));
        }
      delete s.application;
    }
    if (method !== "GET") await save(store);
    return json({ data: { appId: s.application ?? null, redirectUrl: madeUpHost.redirectUrl } });
  }
  const base = `/api/${API_VERSION}/workspaces`;
  if (!url.pathname.startsWith(base)) return fail(404, "not_found", "No such route.");
  const s = await load(store);
  const [id, ...path] = url.pathname.slice(base.length).split("/").filter(Boolean);
  const shown = ({ id, name, kind, currency, createdAt }: Listed): Workspace => ({
    id,
    name,
    kind,
    currency,
    createdAt,
    role: "owner",
  });

  if (!id) {
    if (method === "GET") return json({ data: s.workspaces.map(shown) });
    if (method !== "POST") return fail(404, "not_found", "No such route.");
    const input = readCreate(body);
    if (input._tag === "Failure") return fail(400, "invalid", "Give the workspace a name.");
    const made: Listed = {
      n: s.next++,
      id: `ws-${crypto.randomUUID()}`,
      ...input.success,
      createdAt: new Date().toISOString(),
    };
    s.workspaces.push(made);
    await save(store);
    return json({ data: shown(made) }, 201);
  }

  const workspace = s.workspaces.find((w) => w.id === id);
  if (!workspace) return fail(404, "not_found", "That workspace isn't there.");
  if (!path.length) {
    if (method === "PATCH") {
      const input = readUpdate(body);
      if (input._tag === "Failure") return fail(400, "invalid", "Give the workspace a name.");
      workspace.name = input.success.name;
      await save(store);
      return json({ data: shown(workspace) });
    }
    if (method === "DELETE") {
      s.workspaces = s.workspaces.filter((w) => w !== workspace);
      store.ledgers.delete(workspace.n);
      dropTables(store.platform, tables(workspace.n));
      await save(store);
      return json({ data: null });
    }
    return fail(404, "not_found", "No such route.");
  }

  if (path[0] === "proofs") {
    const kept = await proofBytes(store, actor, workspace, method, path, url, headers, sent);
    if (kept) return kept;
  }
  const asked = {
    method,
    path: path.map(decodeURIComponent),
    query: url.searchParams,
    body,
    actor,
    role: "owner" as const,
    workspace,
  };
  const ledger = ledgerOf(store, workspace.n);
  const answered =
    (await Effect.runPromise(
      ledger.provide(
        handleFeedRequest(ledger, madeUpHost, {
          ...asked,
          state: "made-up",
          now: Date.now(),
          application: applicationOf(s, user.id),
        }),
      ),
    )) ?? ledger.run(handleLedgerRequest(ledger, asked));
  if ("file" in answered)
    return new Response(answered.file.text, {
      headers: {
        "content-type": answered.file.type,
        "content-disposition": `attachment; filename="${answered.file.name}"`,
      },
    });
  return json(answered.body, answered.status);
}

export function installFakeAccounting(
  platform: Host,
  next: typeof globalThis.fetch = globalThis.fetch,
): typeof globalThis.fetch {
  const store: Store = { platform, ledgers: new Map() };
  return async (input, init) => {
    const request = input instanceof Request ? input : null;
    const url = new URL(request ? request.url : String(input));
    if (url.origin !== DEFAULT_API_URL) return next(input, init);
    const sent = init?.body;
    const response = await answer(
      store,
      url,
      (init?.method ?? request?.method ?? "GET").toUpperCase(),
      new Headers(init?.headers ?? request?.headers),
      sent,
    ).catch((error: unknown) => {
      if (!isSqlError(error)) throw error;
      logger.error("accounting", "Ledger storage failed", error.reason.cause);
      return fail(500, "internal", "Otter Accounting couldn't do that. Try again.");
    });
    await new Promise((resolve) => setTimeout(resolve, LATENCY_MS));
    return response;
  };
}

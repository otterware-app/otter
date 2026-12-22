import * as S from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  entryQuerySchema,
  importLineSchema,
  type Actor,
  type ImportLine,
} from "@otter/contracts/accounting";

import { handleLedgerRequest, type LedgerRequest } from "../api.ts";

import { memoryLedger, memorySql } from "./sqlite.ts";
const readEntryQuery = S.decodeUnknownSync(entryQuerySchema);
const readImportLine = S.decodeUnknownSync(importLineSchema);

const robin: Actor = { id: "robin", name: "Robin" };

function setup(sql = memorySql()) {
  let n = 0;
  let clock = Date.UTC(2026, 0, 1);
  const ledger = memoryLedger(sql, { id: () => `id-${++n}`, now: () => (clock += 1000) });
  ledger.run(ledger.seed("personal"));
  const account = ledger.run(
    ledger.createAccount(robin, {
      name: "Main",
      kind: "bank",
      currency: "EUR",
      institution: "N26",
      number: null,
      openingMinor: 100_00,
    }),
  ).data;
  const category = (name: string) =>
    ledger.run(ledger.categories()).find((c) => c.name === name)!.id;
  return { ledger, account, category };
}

const line = (bookedOn: string, amountMinor: number, description: string, more = {}) =>
  readImportLine({ bookedOn, amountMinor, description, ...more } satisfies ImportLine);

const statement = [
  line("2026-01-03", -4_50, "Card payment COFFEE CORNER"),
  line("2026-01-03", -4_50, "Card payment COFFEE CORNER"),
  line("2026-01-05", -62_10, "DELHAIZE BRUSSELS", { counterparty: "Delhaize" }),
  line("2026-01-28", 3200_00, "Salary January", { counterparty: "Acme NV" }),
];

const list = (ledger: ReturnType<typeof setup>["ledger"], query = {}) =>
  ledger.run(ledger.entries(readEntryQuery(query)));

describe("deciding about entries", () => {
  const ready = () => {
    const made = setup();
    const { ledger, account } = made;
    ledger.run(
      ledger.importLines(robin, {
        accountId: account.id,
        name: "s.csv",
        format: "csv",
        lines: statement,
        key: "import-one",
      }),
    );
    const ids = list(ledger).data.map((entry) => entry.id);
    const summary = () => ledger.run(ledger.history(1))[0]!.summary;
    return { ...made, ids, summary };
  };

  it("says in the history what was decided", () => {
    const { ledger, ids, category, summary } = ready();
    const [one, two] = ids as [string, string];
    const food = category("Groceries");
    const amount = ledger.run(ledger.entry(one)).amountMinor;
    ledger.run(ledger.annotate(robin, { ids: [one], set: { note: "Mine" } }));
    expect(summary()).toBe("Edited an entry");
    ledger.run(
      ledger.annotate(robin, { ids: [one, two], set: { categoryId: food, note: "Ours" } }),
    );
    expect(summary()).toBe("Edited 2 entries");
    ledger.run(ledger.annotate(robin, { ids: [one, two], set: { categoryId: food } }));
    expect(summary()).toBe("Edited 2 entries");
    ledger.run(ledger.annotate(robin, { ids: [one], set: { categoryId: null } }));
    expect(summary()).toBe("Categorized an entry");
    ledger.run(
      ledger.annotate(robin, {
        ids: [one],
        set: {
          splits: [
            { categoryId: food, amountMinor: amount - 1, note: "" },
            { categoryId: null, amountMinor: 1, note: "" },
          ],
        },
      }),
    );
    expect(summary()).toBe("Split an entry");
    ledger.run(ledger.annotate(robin, { ids: [one], set: { splits: [] } }));
    expect(summary()).toBe("Categorized an entry");
  });

  it("refuses what isn't there, and parts across several entries", () => {
    const { ledger, ids } = ready();
    const set = (patch: object) => () => ledger.run(ledger.annotate(robin, { ids, set: patch }));
    expect(set({ tabId: "nope" })).toThrow("That tab");
    expect(set({ proofIds: ["nope"] })).toThrow("The proof");
    expect(set({ categoryId: "nope" })).toThrow();
    const parts = [{ categoryId: null, amountMinor: 1, note: "" }];
    expect(set({ splits: parts })).toThrow("Split one entry at a time.");
    expect(() =>
      ledger.run(ledger.annotate(robin, { ids: [ids[0]!], set: { splits: parts } })),
    ).toThrow("don't add up");
  });

  it("keeps each tag once", () => {
    const { ledger, ids } = ready();
    ledger.run(ledger.annotate(robin, { ids: [ids[0]!], set: { tags: ["a", "b", "a"] } }));
    expect(ledger.run(ledger.entry(ids[0]!)).tags).toEqual(["a", "b"]);
    expect(list(ledger, { tag: "b" }).data).toHaveLength(1);
  });

  it("filters by every decision and fact at once", () => {
    const { ledger, account, ids, category } = ready();
    const found = (query: object) => list(ledger, query).data.length;
    const food = category("Groceries");
    ledger.run(
      ledger.annotate(robin, { ids: [ids[0]!], set: { categoryId: food, proofMark: "missing" } }),
    );
    expect(found({ category: food })).toBe(1);
    expect(found({ category: "none" })).toBe(3);
    expect(found({ proof: "missing" })).toBe(1);
    expect(found({ proof: "none" })).toBe(3);
    expect(found({ proof: "attached" })).toBe(0);
    expect(found({ transfers: "hide" })).toBe(4);
    expect(found({ transfers: "only" })).toBe(0);
    expect(found({ min: 0 })).toBe(1);
    expect(found({ max: 0 })).toBe(3);
    expect(found({ direction: "out" })).toBe(3);
    expect(found({ q: "62,10" })).toBe(1);
    expect(found({ q: "coffee 4.5" })).toBe(2);
    expect(found({ q: "100%" })).toBe(0);
    const entry = ledger.run(ledger.entry(ids[0]!));
    expect(
      found({
        category: food,
        account: account.id,
        from: entry.bookedOn,
        to: entry.bookedOn,
        min: entry.amountMinor,
        max: entry.amountMinor,
        source: "import",
        proof: "missing",
        transfers: "hide",
        q: String(Math.abs(entry.amountMinor) / 100),
      }),
    ).toBe(1);
  });
});

describe("importing a statement", () => {
  it("adds its lines and counts them into the balance", () => {
    const { ledger, account } = setup();
    const done = ledger.run(
      ledger.importLines(robin, {
        accountId: account.id,
        name: "january.csv",
        format: "csv",
        lines: statement,
        key: "import-january",
      }),
    );
    expect(done.data).toMatchObject({ added: 4, duplicates: 0, undone: false });
    expect(ledger.run(ledger.accounts())[0]).toMatchObject({
      balanceMinor: 100_00 - 4_50 - 4_50 - 62_10 + 3200_00,
      entryCount: 4,
      lastBookedOn: "2026-01-28",
    });
    expect(ledger.run(ledger.overview()).uncategorized).toBe(4);
  });

  it("keeps a line the statement holds twice, and skips what the ledger already has", () => {
    const { ledger, account } = setup();
    const send = (lines: typeof statement, key: string) =>
      ledger.run(
        ledger.importLines(robin, {
          accountId: account.id,
          name: "s.csv",
          format: "csv",
          lines,
          key,
        }),
      ).data;
    // The first statement ends mid-day, with one of the two coffees.
    expect(send(statement.slice(0, 1), "first")).toMatchObject({ added: 1, duplicates: 0 });
    expect(ledger.run(ledger.previewImport(account.id, statement))).toEqual({
      lines: ["duplicate", "new", "new", "new"],
      new: 3,
      duplicates: 1,
    });
    expect(send(statement, "second")).toMatchObject({ added: 3, duplicates: 1 });
    expect(send(statement, "third")).toMatchObject({ added: 0, duplicates: 4 });
    expect(list(ledger).data).toHaveLength(4);
  });

  it("imports once when the same import is sent twice", () => {
    const { ledger, account } = setup();
    const input = {
      accountId: account.id,
      name: "s.csv",
      format: "csv" as const,
      lines: statement,
      key: "same-key",
    };
    const first = ledger.run(ledger.importLines(robin, input));
    const second = ledger.run(ledger.importLines(robin, input));
    expect(second).toEqual(first);
    expect(list(ledger).data).toHaveLength(4);
  });

  it("knows a line by the bank's own id, whatever its text says now", () => {
    const { ledger, account } = setup();
    const send = (description: string, key: string) =>
      ledger.run(
        ledger.importLines(robin, {
          accountId: account.id,
          name: "s.coda",
          format: "coda",
          lines: [line("2026-02-01", -10_00, description, { externalId: "bank-1" })],
          key,
        }),
      ).data;
    expect(send("PENDING SHOP", "a").added).toBe(1);
    expect(send("SHOP BRUSSELS", "b")).toMatchObject({ added: 0, duplicates: 1 });
  });

  it.each(["mixed", "duplicate-only"])(
    "rolls back newly learned bank IDs when a %s import fails",
    (kind) => {
      const sql = memorySql();
      const { ledger, account } = setup(sql);
      const input = {
        accountId: account.id,
        name: "original.csv",
        format: "csv" as const,
        key: "original",
        lines: statement.slice(2),
      };
      ledger.run(ledger.importLines(robin, input));
      const history = ledger.run(ledger.history(10));
      const known = input.lines.map((l, i) => ({ ...l, externalId: `bank-${i}` }));
      const revised = known.map((l) => ({ ...l, description: "Corrected by the bank" }));
      const mixed = kind === "mixed";
      const next = {
        ...input,
        key: "named",
        lines: mixed ? [...known, statement[0]!] : known,
      };
      const failAt = mixed
        ? "BEFORE INSERT ON ledger_batches"
        : "BEFORE UPDATE OF external_id ON ledger_lines WHEN NEW.external_id = 'bank-1'";
      ledger.run(
        sql.unsafe(
          `CREATE TRIGGER stop_import ${failAt} BEGIN SELECT RAISE(ABORT, 'Import stopped'); END`,
        ),
      );
      expect(() => ledger.run(ledger.importLines(robin, next))).toThrow("Import stopped");
      expect(ledger.run(ledger.history(10))).toEqual(history);
      expect(list(ledger).data).toHaveLength(2);
      expect(ledger.run(ledger.previewImport(account.id, revised)).new).toBe(2);

      ledger.run(sql`DROP TRIGGER stop_import`);
      const retried = ledger.run(ledger.importLines(robin, next));
      expect(retried.data).toMatchObject({ added: mixed ? 1 : 0, duplicates: 2 });
      expect(ledger.run(ledger.previewImport(account.id, revised)).duplicates).toBe(2);
      if (!mixed) {
        expect(retried.batch).toBeNull();
        expect(ledger.run(ledger.history(10))).toEqual(history);
      }
    },
  );

  it("is taken back whole by undo, and brought back by undoing that", () => {
    const { ledger, account } = setup();
    const done = ledger.run(
      ledger.importLines(robin, {
        accountId: account.id,
        name: "january.csv",
        format: "csv",
        lines: statement,
        key: "import-january",
      }),
    );
    const undone = ledger.run(ledger.undo(robin, done.batch!));
    expect(list(ledger).data).toHaveLength(0);
    expect(ledger.run(ledger.accounts())[0]!.balanceMinor).toBe(100_00);
    expect(ledger.run(ledger.imports())[0]!.undone).toBe(true);
    // Undone, its lines are no longer duplicates of anything.
    expect(ledger.run(ledger.previewImport(account.id, statement)).new).toBe(4);
    expect(() => ledger.run(ledger.undo(robin, done.batch!))).toThrow("already undone");
    ledger.run(ledger.undo(robin, undone.batch!));
    expect(list(ledger).data).toHaveLength(4);
    expect(ledger.run(ledger.history(10)).map((b) => b.summary)).toEqual([
      "Redid: Imported 4 entries from january.csv",
      "Undid: Imported 4 entries from january.csv",
      "Imported 4 entries from january.csv",
      "Added the account Main",
    ]);
  });
});

function imported() {
  const made = setup();
  made.ledger.run(
    made.ledger.importLines(robin, {
      accountId: made.account.id,
      name: "january.csv",
      format: "csv",
      lines: statement,
      key: "import-january",
    }),
  );
  const [salary, groceries, coffee, coffeeToo] = list(made.ledger).data;
  return {
    ...made,
    salary: salary!,
    groceries: groceries!,
    coffee: coffee!,
    coffeeToo: coffeeToo!,
  };
}

describe("a statement imported again", () => {
  it("can't have its undone import brought back over the same lines", () => {
    const { ledger, account } = setup();
    const send = (key: string) =>
      ledger.run(
        ledger.importLines(robin, {
          accountId: account.id,
          name: `${key}.csv`,
          format: "csv",
          lines: statement,
          key,
        }),
      );
    const first = send("import-one");
    const undone = ledger.run(ledger.undo(robin, first.batch!));
    expect(send("import-two").data.added).toBe(4);
    // Redoing the first would hold every line twice.
    expect(() => ledger.run(ledger.undo(robin, undone.batch!))).toThrow("in the ledger again");
    expect(list(ledger).data).toHaveLength(4);
    expect(ledger.run(ledger.accounts())[0]!.balanceMinor).toBe(100_00 + 3200_00 - 62_10 - 9_00);

    // Nor the second over the first, brought back in between.
    const second = ledger.run(ledger.history(1))[0]!.batch;
    const secondUndone = ledger.run(ledger.undo(robin, second));
    ledger.run(ledger.undo(robin, undone.batch!));
    expect(() => ledger.run(ledger.undo(robin, secondUndone.batch!))).toThrow(
      "in the ledger again",
    );
    expect(list(ledger).data).toHaveLength(4);
  });

  it("brings back an undone import beside a twin the ledger held before it", () => {
    const { ledger, account } = setup();
    const coffee = line("2026-01-03", -4_50, "Card payment COFFEE CORNER");
    const send = (key: string, lines: ReturnType<typeof line>[]) =>
      ledger.run(
        ledger.importLines(robin, { accountId: account.id, name: key, format: "csv", lines, key }),
      );
    send("morning.csv", [coffee]);
    const whole = send("day.csv", [coffee, coffee]);
    expect(whole.data).toMatchObject({ added: 1, duplicates: 1 });
    const undone = ledger.run(ledger.undo(robin, whole.batch!));
    ledger.run(ledger.undo(robin, undone.batch!));
    expect(list(ledger).data).toHaveLength(2);

    // Also when the first import was undone and brought back in between: it was there when the
    // second was made, so the second's coffee is still another one.
    const first = ledger
      .run(ledger.history(10))
      .find((b) => b.summary.includes("morning.csv"))!.batch;
    const again = ledger.run(ledger.undo(robin, ledger.run(ledger.history(1))[0]!.batch));
    const firstUndone = ledger.run(ledger.undo(robin, first));
    ledger.run(ledger.undo(robin, firstUndone.batch!));
    ledger.run(ledger.undo(robin, again.batch!));
    expect(list(ledger).data).toHaveLength(2);
  });

  it("gives a line held from a CSV the bank's id, so the bank's later wording adds no second", () => {
    const { ledger, account } = setup();
    const send = (key: string, lines: ReturnType<typeof line>[]) =>
      ledger.run(
        ledger.importLines(robin, { accountId: account.id, name: key, format: "feed", lines, key }),
      );
    send("import-csv", [line("2026-01-05", -62_10, "DELHAIZE BRUSSELS")]);
    const named = { externalId: "bank-ref-1" };
    expect(
      send("sync-1", [line("2026-01-05", -62_10, "DELHAIZE BRUSSELS", named)]).data,
    ).toMatchObject({
      added: 0,
      duplicates: 1,
    });
    expect(
      send("sync-2", [line("2026-01-05", -62_10, "Delhaize Brussels card 4411", named)]).data,
    ).toMatchObject({ added: 0, duplicates: 1 });
    expect(list(ledger).data).toHaveLength(1);
  });
});

describe("what's decided about a line", () => {
  it("categorizes many at once and undoes them together", () => {
    const { ledger, category, coffee, coffeeToo } = imported();
    const done = ledger.run(
      ledger.annotate(robin, {
        ids: [coffee.id, coffeeToo.id],
        set: { categoryId: category("Restaurants & cafés") },
      }),
    );
    expect(done.data.changed).toBe(2);
    expect(ledger.run(ledger.overview()).uncategorized).toBe(2);
    expect(ledger.run(ledger.history(1))[0]!.summary).toBe("Categorized 2 entries");
    ledger.run(ledger.undo(robin, done.batch!));
    expect(ledger.run(ledger.overview()).uncategorized).toBe(4);
  });

  it("leaves a later correction alone when an earlier edit is undone", () => {
    const { ledger, category, coffee, coffeeToo } = imported();
    const bulk = ledger.run(
      ledger.annotate(robin, {
        ids: [coffee.id, coffeeToo.id],
        set: { categoryId: category("Groceries") },
      }),
    );
    ledger.run(
      ledger.annotate(robin, { ids: [coffee.id], set: { categoryId: category("Going out") } }),
    );
    expect(ledger.run(ledger.undo(robin, bulk.batch!)).data).toEqual({ reverted: 1, skipped: 1 });
    expect(ledger.run(ledger.entry(coffee.id)).categoryId).toBe(category("Going out"));
    expect(ledger.run(ledger.entry(coffeeToo.id)).categoryId).toBeNull();
  });

  it("writes nothing when nothing changes", () => {
    const { ledger, coffee } = imported();
    expect(ledger.run(ledger.annotate(robin, { ids: [coffee.id], set: { note: "" } }))).toEqual({
      data: { changed: 0 },
      batch: null,
    });
  });

  it("splits a line into parts that add up, and a category replaces them", () => {
    const { ledger, category, groceries } = imported();
    const parts = [
      { categoryId: category("Groceries"), amountMinor: -50_00, note: "" },
      { categoryId: category("Household"), amountMinor: -12_10, note: "bin bags" },
    ];
    expect(() =>
      ledger.run(
        ledger.annotate(robin, {
          ids: [groceries.id],
          set: { splits: [parts[0]!, { ...parts[1]!, amountMinor: -1 }] },
        }),
      ),
    ).toThrow("don't add up");
    ledger.run(ledger.annotate(robin, { ids: [groceries.id], set: { splits: parts } }));
    expect(ledger.run(ledger.entry(groceries.id))).toMatchObject({
      categoryId: null,
      splits: parts,
    });
    expect(list(ledger, { category: category("Housing") }).data.map((e) => e.id)).toEqual([
      groceries.id,
    ]);
    expect(list(ledger, { category: "none" }).data).toHaveLength(3);
    ledger.run(
      ledger.annotate(robin, { ids: [groceries.id], set: { categoryId: category("Groceries") } }),
    );
    expect(ledger.run(ledger.entry(groceries.id)).splits).toEqual([]);
  });

  it("keeps the bank's words beside the merchant's name, and finds either", () => {
    const { ledger, groceries } = imported();
    ledger.run(
      ledger.annotate(robin, {
        ids: [groceries.id],
        set: { merchant: "Delhaize", note: "party supplies", tags: ["flat"] },
      }),
    );
    const found = ledger.run(ledger.entry(groceries.id));
    expect(found).toMatchObject({ description: "DELHAIZE BRUSSELS", merchant: "Delhaize" });
    expect(found.history).toHaveLength(1);
    for (const q of ["delhaize brus", "party", "flat", "62.10", "62,10"])
      expect(list(ledger, { q }).data.map((e) => e.id)).toEqual([groceries.id]);
    expect(list(ledger, { tag: "flat" }).data).toHaveLength(1);
    expect(list(ledger, { q: "100%" }).data).toHaveLength(0);
  });
});

describe("a manual entry", () => {
  it("is added once per key, edited, and deleted, each undoable", () => {
    const { ledger, category } = setup();
    const wallet = ledger.run(
      ledger.createAccount(robin, {
        name: "Wallet",
        kind: "cash",
        currency: "EUR",
        institution: null,
        number: null,
        openingMinor: 0,
      }),
    ).data;
    const input = {
      accountId: wallet.id,
      bookedOn: "2026-01-10",
      amountMinor: -3_00,
      description: "Bread",
      counterparty: null,
      categoryId: category("Groceries"),
      note: "",
      key: "device-key-1",
    };
    const added = ledger.run(ledger.createEntry(robin, input));
    expect(ledger.run(ledger.createEntry(robin, input))).toEqual({ data: added.data, batch: null });
    expect(added.data).toMatchObject({ source: "manual", currency: "EUR", amountMinor: -3_00 });

    const edited = ledger.run(ledger.amendEntry(robin, added.data.id, { amountMinor: -3_50 }));
    expect(ledger.run(ledger.accounts()).find((a) => a.id === wallet.id)!.balanceMinor).toBe(-3_50);
    ledger.run(ledger.undo(robin, edited.batch!));
    expect(ledger.run(ledger.entry(added.data.id)).amountMinor).toBe(-3_00);

    const removed = ledger.run(ledger.removeEntry(robin, added.data.id));
    expect(() => ledger.run(ledger.entry(added.data.id))).toThrow("isn't there");
    ledger.run(ledger.undo(robin, removed.batch!));
    expect(ledger.run(ledger.entry(added.data.id)).description).toBe("Bread");
  });

  it("is the only kind of line whose facts change", () => {
    const { ledger, coffee } = imported();
    expect(() => ledger.run(ledger.amendEntry(robin, coffee.id, { amountMinor: 1 }))).toThrow(
      "stays as the bank stated it",
    );
    expect(() => ledger.run(ledger.removeEntry(robin, coffee.id))).toThrow(
      "stays as the bank stated it",
    );
  });
});

describe("what was decided on an entry's amount", () => {
  function cash() {
    const made = setup();
    const { ledger, account } = made;
    const wallet = ledger.run(
      ledger.createAccount(robin, {
        name: "Wallet",
        kind: "cash",
        currency: "EUR",
        institution: null,
        number: null,
        openingMinor: 0,
      }),
    ).data;
    const add = (accountId: string, amountMinor: number, key: string) =>
      ledger.run(
        ledger.createEntry(robin, {
          accountId,
          bookedOn: "2026-01-10",
          amountMinor,
          description: "Cash",
          counterparty: null,
          categoryId: null,
          note: "",
          key,
        }),
      ).data;
    return { ...made, wallet, out: add(account.id, -50_00, "entry-key-out"), add };
  }

  it("comes apart as a transfer when one side's amount is edited, and back with undo", () => {
    const { ledger, wallet, out, add } = cash();
    const into = add(wallet.id, 50_00, "entry-key-in");
    ledger.run(ledger.pairTransfers(robin, [[out.id, into.id]]));
    const edited = ledger.run(ledger.amendEntry(robin, into.id, { amountMinor: 40_00 }));
    expect(ledger.run(ledger.entry(into.id)).pairedWith).toBeNull();
    expect(ledger.run(ledger.entry(out.id)).pairedWith).toBeNull();
    expect(list(ledger).totals[0]).toMatchObject({ transfers: 0, outMinor: -50_00 });
    // A new description leaves a transfer what it was.
    ledger.run(ledger.undo(robin, edited.batch!));
    expect(ledger.run(ledger.entry(into.id))).toMatchObject({
      amountMinor: 50_00,
      pairedWith: out.id,
    });
    ledger.run(ledger.amendEntry(robin, into.id, { description: "From the ATM" }));
    expect(ledger.run(ledger.entry(out.id)).pairedWith).toBe(into.id);

    // Undone after the other side changed too, the two stay apart: they no longer add up.
    const apart = ledger.run(ledger.amendEntry(robin, into.id, { amountMinor: 40_00 }));
    ledger.run(ledger.amendEntry(robin, out.id, { amountMinor: -60_00 }));
    expect(ledger.run(ledger.undo(robin, apart.batch!)).data).toEqual({ reverted: 1, skipped: 2 });
    expect(ledger.run(ledger.entry(into.id))).toMatchObject({
      amountMinor: 50_00,
      pairedWith: null,
    });
    expect(ledger.run(ledger.entry(out.id))).toMatchObject({
      amountMinor: -60_00,
      pairedWith: null,
    });
  });

  function splitCash() {
    const made = cash();
    const parts = [
      { categoryId: made.category("Groceries"), amountMinor: -20_00, note: "" },
      { categoryId: made.category("Household"), amountMinor: -30_00, note: "" },
    ];
    made.ledger.run(made.ledger.annotate(robin, { ids: [made.out.id], set: { splits: parts } }));
    return { ...made, parts };
  }

  it("undoes and redoes a manual amount and its cleared splits together", () => {
    const { ledger, out, parts } = splitCash();
    const edited = ledger.run(ledger.amendEntry(robin, out.id, { amountMinor: -60_00 }));
    expect(ledger.run(ledger.entry(out.id))).toMatchObject({ amountMinor: -60_00, splits: [] });
    const undone = ledger.run(ledger.undo(robin, edited.batch!));
    expect(undone.data).toEqual({ reverted: 2, skipped: 0 });
    expect(ledger.run(ledger.entry(out.id))).toMatchObject({ amountMinor: -50_00, splits: parts });
    const redone = ledger.run(ledger.undo(robin, undone.batch!));
    expect(redone.data).toEqual({ reverted: 2, skipped: 0 });
    expect(ledger.run(ledger.entry(out.id))).toMatchObject({ amountMinor: -60_00, splits: [] });
  });

  it("leaves a later amount untouched when undo would restore parts that no longer fit", () => {
    const { ledger, out } = splitCash();
    const edited = ledger.run(ledger.amendEntry(robin, out.id, { amountMinor: -60_00 }));
    ledger.run(ledger.amendEntry(robin, out.id, { amountMinor: -70_00 }));
    expect(() => ledger.run(ledger.undo(robin, edited.batch!))).toThrow("changed since");
    expect(ledger.run(ledger.entry(out.id))).toMatchObject({ amountMinor: -70_00, splits: [] });
  });

  it("keeps the category chosen after a manual edit instead of restoring old splits over it", () => {
    const { ledger, out, category } = splitCash();
    const edited = ledger.run(ledger.amendEntry(robin, out.id, { amountMinor: -60_00 }));
    const categoryId = category("Going out");
    ledger.run(ledger.annotate(robin, { ids: [out.id], set: { categoryId } }));
    expect(ledger.run(ledger.undo(robin, edited.batch!)).data).toEqual({ reverted: 1, skipped: 1 });
    expect(ledger.run(ledger.entry(out.id))).toMatchObject({
      amountMinor: -50_00,
      categoryId,
      splits: [],
    });
  });

  it("keeps an amount its parts or its transfer were since decided on, when an older edit is undone", () => {
    const { ledger, category, wallet, out, add } = cash();
    const edited = ledger.run(ledger.amendEntry(robin, out.id, { amountMinor: -80_00 }));
    ledger.run(
      ledger.annotate(robin, {
        ids: [out.id],
        set: {
          splits: [
            { categoryId: category("Groceries"), amountMinor: -50_00, note: "" },
            { categoryId: category("Household"), amountMinor: -30_00, note: "" },
          ],
        },
      }),
    );
    expect(() => ledger.run(ledger.undo(robin, edited.batch!))).toThrow("changed since");
    expect(ledger.run(ledger.entry(out.id))).toMatchObject({ amountMinor: -80_00 });

    // The same for a transfer paired since on the amount it has now.
    ledger.run(ledger.annotate(robin, { ids: [out.id], set: { splits: [] } }));
    const into = add(wallet.id, 80_00, "entry-key-into");
    ledger.run(ledger.pairTransfers(robin, [[out.id, into.id]]));
    expect(() => ledger.run(ledger.undo(robin, edited.batch!))).toThrow("changed since");
    expect(ledger.run(ledger.entry(out.id))).toMatchObject({
      amountMinor: -80_00,
      pairedWith: into.id,
    });
  });
});

describe("the list", () => {
  it("pages through every sort without repeating or missing a line", () => {
    const { ledger, account } = setup();
    ledger.run(
      ledger.importLines(robin, {
        accountId: account.id,
        name: "year.csv",
        format: "csv",
        lines: Array.from({ length: 25 }, (_, i) =>
          line(
            `2026-02-${String((i % 5) + 1).padStart(2, "0")}`,
            (i % 4) * -100 - 100,
            `Line ${i}`,
          ),
        ),
        key: "import-year",
      }),
    );
    for (const sort of ["newest", "oldest", "highest", "lowest"] as const) {
      const seen: string[] = [];
      const order: (string | number)[] = [];
      for (let cursor: string | undefined, pages = 0; pages < 10; pages++) {
        const page = list(ledger, { sort, limit: 7, cursor });
        seen.push(...page.data.map((e) => e.id));
        order.push(
          ...page.data.map((e) =>
            sort === "highest" || sort === "lowest" ? e.amountMinor : e.bookedOn,
          ),
        );
        if (!page.pagination.nextCursor) break;
        cursor = page.pagination.nextCursor;
      }
      expect(new Set(seen).size).toBe(25);
      expect(seen).toHaveLength(25);
      const sorted = order.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      expect(order).toEqual(sort === "newest" || sort === "highest" ? sorted.toReversed() : sorted);
    }
  });

  it("filters by day, direction and amount, with totals of all that match", () => {
    const { ledger } = imported();
    expect(list(ledger, { direction: "in" }).totals).toEqual([
      { currency: "EUR", count: 1, inMinor: 3200_00, outMinor: 0, transfers: 0 },
    ]);
    expect(list(ledger, { from: "2026-01-04", to: "2026-01-27" }).data).toHaveLength(1);
    expect(list(ledger, { max: -5_00 }).data).toHaveLength(1);
    expect(list(ledger, { limit: 1 }).totals[0]).toMatchObject({
      count: 4,
      inMinor: 3200_00,
      outMinor: -71_10,
    });
  });
});

describe("a transfer between two accounts", () => {
  function twoAccounts() {
    const made = setup();
    const { ledger, account } = made;
    const savings = ledger.run(
      ledger.createAccount(robin, {
        name: "Savings",
        kind: "savings",
        currency: "EUR",
        institution: null,
        number: null,
        openingMinor: 0,
      }),
    ).data;
    const send = (accountId: string, key: string, lines: ReturnType<typeof line>[]) =>
      ledger.run(
        ledger.importLines(robin, { accountId, name: `${key}.csv`, format: "csv", lines, key }),
      );
    send(account.id, "main-statement", [
      line("2026-03-02", -300_00, "Transfer to savings"),
      line("2026-03-06", -50_00, "ATM WITHDRAWAL"),
      line("2026-03-09", -20_00, "Bookshop"),
      line("2026-03-28", 3200_00, "Salary"),
    ]);
    const arrived = send(savings.id, "savings-statement", [
      line("2026-03-03", 300_00, "From main account"),
    ]);
    const find = (q: string) => list(ledger, { q }).data[0]!;
    return { ...made, savings, arrived, find };
  }

  it("is suggested where money left one account as it arrived in another", () => {
    const { ledger, find } = twoAccounts();
    expect(ledger.run(ledger.overview()).transfersToPair).toBe(1);
    expect(ledger.run(ledger.suggestedTransfers()).map((s) => [s.out.id, s.in.id])).toEqual([
      [find("transfer to savings").id, find("from main account").id],
    ]);
  });

  it("counts as neither spending nor income once paired, and comes apart again", () => {
    const { ledger, find } = twoAccounts();
    const out = find("transfer to savings");
    const into = find("from main account");
    const done = ledger.run(ledger.pairTransfers(robin, [[out.id, into.id]]));
    expect(ledger.run(ledger.entry(out.id)).pairedWith).toBe(into.id);
    expect(ledger.run(ledger.entry(into.id)).pairedWith).toBe(out.id);
    expect(list(ledger).totals).toEqual([
      { currency: "EUR", count: 5, inMinor: 3200_00, outMinor: -70_00, transfers: 2 },
    ]);
    expect(ledger.run(ledger.overview())).toMatchObject({ uncategorized: 3, transfersToPair: 0 });
    expect(list(ledger, { transfers: "only" }).data).toHaveLength(2);
    expect(list(ledger, { transfers: "hide" }).data).toHaveLength(3);
    expect(() => ledger.run(ledger.pairTransfers(robin, [[out.id, find("salary").id]]))).toThrow(
      "one side of one transfer",
    );

    ledger.run(ledger.undo(robin, done.batch!));
    expect(ledger.run(ledger.entry(out.id)).pairedWith).toBeNull();
    ledger.run(ledger.pairTransfers(robin, [[out.id, into.id]]));
    ledger.run(ledger.unpairTransfer(robin, into.id));
    expect(ledger.run(ledger.entry(out.id)).pairedWith).toBeNull();
    expect(ledger.run(ledger.overview()).transfersToPair).toBe(1);
  });

  it("refuses what isn't one: the same account, the same direction, amounts that differ", () => {
    const { ledger, find } = twoAccounts();
    const pair = (a: string, b: string) => () =>
      ledger.run(ledger.pairTransfers(robin, [[find(a).id, find(b).id]]));
    expect(pair("atm", "bookshop")).toThrow("between two accounts");
    expect(pair("bookshop", "from main account")).toThrow("leaves one account as it arrives");
  });

  it("is whole only while both sides are there", () => {
    const { ledger, find, arrived } = twoAccounts();
    const out = find("transfer to savings");
    ledger.run(ledger.pairTransfers(robin, [[out.id, find("from main account").id]]));
    const undone = ledger.run(ledger.undo(robin, arrived.batch!));
    expect(ledger.run(ledger.entry(out.id)).pairedWith).toBeNull();
    expect(list(ledger).totals[0]).toMatchObject({ outMinor: -370_00, transfers: 0 });
    ledger.run(ledger.undo(robin, undone.batch!));
    expect(ledger.run(ledger.entry(out.id)).pairedWith).not.toBeNull();
  });

  it("gets its other side by hand where an account has no statements, as one change", () => {
    const { ledger, find } = twoAccounts();
    const wallet = ledger.run(
      ledger.createAccount(robin, {
        name: "Wallet",
        kind: "cash",
        currency: "EUR",
        institution: null,
        number: null,
        openingMinor: 0,
      }),
    ).data;
    const atm = find("atm withdrawal");
    const done = ledger.run(ledger.addCounterpart(robin, atm.id, wallet.id));
    expect(done.data).toMatchObject({
      accountId: wallet.id,
      amountMinor: 50_00,
      description: "From Main",
      source: "manual",
      pairedWith: atm.id,
    });
    expect(ledger.run(ledger.accounts()).find((a) => a.id === wallet.id)!.balanceMinor).toBe(50_00);
    expect(ledger.run(ledger.history(1))[0]!.summary).toBe("Recorded a transfer to Wallet");

    // Deleting the cash side leaves the withdrawal an entry of its own.
    ledger.run(ledger.removeEntry(robin, done.data.id));
    expect(ledger.run(ledger.entry(atm.id)).pairedWith).toBeNull();
    ledger.run(ledger.undo(robin, ledger.run(ledger.history(1))[0]!.batch));
    expect(ledger.run(ledger.entry(atm.id)).pairedWith).toBe(done.data.id);

    ledger.run(ledger.undo(robin, done.batch!));
    expect(() => ledger.run(ledger.entry(done.data.id))).toThrow("isn't there");
    expect(ledger.run(ledger.entry(atm.id)).pairedWith).toBeNull();
  });
});

describe("a rule", () => {
  const rule = (text: string, categoryId: string, more = {}) => ({
    match: { text },
    set: { categoryId, merchant: null },
    applyToPast: false,
    ...more,
  });

  it("retains future rule fields and their order through removal, history and undo", () => {
    const sql = memorySql();
    const { ledger, category } = setup(sql);
    const match = { future: { nested: true }, text: "Coffee" };
    const set = { merchant: null, extra: [1, 2], categoryId: category("Groceries") };
    const made = ledger.run(ledger.createRule(robin, { match, set, applyToPast: false }));
    const { id } = made.data.rule;
    ledger.run(
      sql`INSERT INTO ledger_rules (id,match,effect,position) VALUES ('unknown','{}','{}',2)`,
    );
    expect(ledger.run(ledger.rules())).toEqual([{ id, match, set }]);
    const removed = ledger.run(ledger.removeRule(robin, id));
    const bytes = JSON.stringify({ match, set });
    expect(
      ledger.run(sql`SELECT before FROM ledger_changes WHERE batch = ${removed.batch}`),
    ).toEqual([{ before: bytes }]);
    expect(JSON.stringify(ledger.run(ledger.changes(0, 100)).at(-1)?.before)).toBe(bytes);
    ledger.run(ledger.undo(robin, removed.batch!));
    expect(ledger.run(sql`SELECT match,effect FROM ledger_rules WHERE id = ${id}`)).toEqual([
      { match: JSON.stringify(match), effect: JSON.stringify(set) },
    ]);
  });

  it("is tried against the ledger before it exists", () => {
    const { ledger } = imported();
    expect(ledger.run(ledger.previewRule({ text: "coffee corner" }))).toMatchObject({
      matches: 2,
      uncategorized: 2,
    });
    expect(ledger.run(ledger.previewRule({ text: "ACME", direction: "out" })).matches).toBe(0);
    expect(ledger.run(ledger.previewRule({ text: "100%" })).matches).toBe(0);
  });

  it("decides the past it's asked to, and only what nobody decided", () => {
    const { ledger, category, coffee, coffeeToo } = imported();
    ledger.run(
      ledger.annotate(robin, { ids: [coffee.id], set: { categoryId: category("Going out") } }),
    );
    const made = ledger.run(
      ledger.createRule(robin, {
        match: { text: "Coffee Corner" },
        set: { categoryId: category("Restaurants & cafés"), merchant: "Coffee Corner" },
        applyToPast: true,
      }),
    );
    expect(made.data.applied).toBe(1);
    expect(ledger.run(ledger.entry(coffee.id))).toMatchObject({
      categoryId: category("Going out"),
      ruleId: null,
    });
    expect(ledger.run(ledger.entry(coffeeToo.id))).toMatchObject({
      categoryId: category("Restaurants & cafés"),
      merchant: "Coffee Corner",
      ruleId: made.data.rule.id,
    });
    expect(ledger.run(ledger.history(1))[0]!.summary).toBe(
      "Added a rule for “Coffee Corner” and applied it to an entry",
    );
    expect(() =>
      ledger.run(ledger.createRule(robin, rule("coffee corner", category("Groceries")))),
    ).toThrow("already a rule");

    // One undo takes back the rule and what it decided.
    ledger.run(ledger.undo(robin, made.batch!));
    expect(ledger.run(ledger.rules())).toEqual([]);
    expect(ledger.run(ledger.entry(coffeeToo.id))).toMatchObject({
      categoryId: null,
      merchant: null,
    });
  });

  it("decides new lines as they're imported, the oldest rule first, and steps back when overruled", () => {
    const { ledger, account, category } = setup();
    const first = ledger.run(ledger.createRule(robin, rule("delhaize", category("Groceries")))).data
      .rule;
    ledger.run(ledger.createRule(robin, rule("brussels", category("Going out"))));
    ledger.run(
      ledger.importLines(robin, {
        accountId: account.id,
        name: "january.csv",
        format: "csv",
        lines: statement,
        key: "import-january",
      }),
    );
    const groceries = list(ledger, { q: "delhaize" }).data[0]!;
    expect(groceries).toMatchObject({ categoryId: category("Groceries"), ruleId: first.id });
    expect(ledger.run(ledger.overview()).uncategorized).toBe(3);
    expect(ledger.run(ledger.history(1))[0]!.summary).toBe("Imported 4 entries from january.csv");

    ledger.run(
      ledger.annotate(robin, { ids: [groceries.id], set: { categoryId: category("Household") } }),
    );
    expect(ledger.run(ledger.entry(groceries.id)).ruleId).toBeNull();

    ledger.run(ledger.removeRule(robin, first.id));
    expect(ledger.run(ledger.rules()).map((r) => r.match.text)).toEqual(["brussels"]);
  });

  it("decides an entry added by hand that has no category", () => {
    const { ledger, account, category } = setup();
    ledger.run(ledger.createRule(robin, rule("bakery", category("Groceries"))));
    const entry = (description: string, key: string, categoryId: string | null = null) =>
      ledger.run(
        ledger.createEntry(robin, {
          accountId: account.id,
          bookedOn: "2026-01-10",
          amountMinor: -3_00,
          description,
          counterparty: null,
          categoryId,
          note: "",
          key,
        }),
      ).data;
    expect(entry("Bakery on the corner", "entry-key-1").categoryId).toBe(category("Groceries"));
    expect(entry("Bakery for the party", "entry-key-2", category("Going out")).categoryId).toBe(
      category("Going out"),
    );
  });
});

describe("proof", () => {
  const receipt = (sha: string, more = {}) => ({
    name: "receipt.pdf",
    contentType: "application/pdf",
    size: 1200,
    sha256: sha.repeat(64).slice(0, 64),
    source: "upload" as const,
    origin: null,
    ...more,
  });

  it("is attached to its entry as it's added, and the entry says so", () => {
    const { ledger, groceries } = imported();
    const added = ledger.run(ledger.addProof(robin, receipt("a", { entryId: groceries.id })));
    expect(added.data).toMatchObject({ name: "receipt.pdf", entries: 1, addedBy: robin });
    expect(ledger.run(ledger.entry(groceries.id)).proofIds).toEqual([added.data.id]);
    expect(list(ledger, { proof: "attached" }).data.map((e) => e.id)).toEqual([groceries.id]);
    expect(list(ledger, { proof: "none" }).data).toHaveLength(3);
    ledger.run(ledger.undo(robin, added.batch!));
    expect(ledger.run(ledger.entry(groceries.id)).proofIds).toEqual([]);
    expect(ledger.run(ledger.proofs())).toEqual([]);
  });

  it("is one proof however often the same file is sent", () => {
    const { ledger, groceries, coffee } = imported();
    const first = ledger.run(
      ledger.addProof(robin, receipt("b", { source: "mail", origin: { messageId: "m1" } })),
    );
    expect(first.data.entries).toBe(0);
    expect(ledger.run(ledger.proofs(true))).toHaveLength(1);
    const again = ledger.run(ledger.addProof(robin, receipt("b", { name: "forwarded again.pdf" })));
    expect(again).toMatchObject({ data: { id: first.data.id, name: "receipt.pdf" }, batch: null });
    // Sent again for an entry, it is attached there, and still one file.
    ledger.run(ledger.addProof(robin, receipt("b", { entryId: groceries.id })));
    ledger.run(ledger.annotate(robin, { ids: [coffee.id], set: { proofIds: [first.data.id] } }));
    expect(ledger.run(ledger.proofs())).toMatchObject([{ id: first.data.id, entries: 2 }]);
    expect(ledger.run(ledger.proofs(true))).toEqual([]);
  });

  it("can be owed or unneeded, until there is some", () => {
    const { ledger, coffee } = imported();
    ledger.run(ledger.annotate(robin, { ids: [coffee.id], set: { proofMark: "missing" } }));
    expect(list(ledger, { proof: "missing" }).data.map((e) => e.id)).toEqual([coffee.id]);
    const added = ledger.run(ledger.addProof(robin, receipt("c", { entryId: coffee.id })));
    expect(ledger.run(ledger.entry(coffee.id))).toMatchObject({
      proofMark: null,
      proofIds: [added.data.id],
    });
    expect(list(ledger, { proof: "missing" }).data).toEqual([]);
    expect(() =>
      ledger.run(
        ledger.annotate(robin, { ids: [coffee.id], set: { proofIds: ["no-such-proof"] } }),
      ),
    ).toThrow("isn't there");
  });

  it("leaves every entry it was on when it's removed, and returns with one undo", () => {
    const { ledger, groceries, coffee } = imported();
    const added = ledger.run(ledger.addProof(robin, receipt("d", { entryId: groceries.id }))).data;
    ledger.run(ledger.annotate(robin, { ids: [coffee.id], set: { proofIds: [added.id] } }));
    const removed = ledger.run(ledger.removeProof(robin, added.id));
    expect(ledger.run(ledger.entry(groceries.id)).proofIds).toEqual([]);
    expect(ledger.run(ledger.entry(coffee.id)).proofIds).toEqual([]);
    expect(() => ledger.run(ledger.proof(added.id))).toThrow("isn't there");
    ledger.run(ledger.undo(robin, removed.batch!));
    expect(ledger.run(ledger.proof(added.id)).entries).toBe(2);
    expect(ledger.run(ledger.entry(coffee.id)).proofIds).toEqual([added.id]);
  });

  const says = (amountMinor: number, issuedOn: string | null, merchant: string | null = null) => ({
    amountMinor,
    currency: "EUR",
    issuedOn,
    merchant,
  });

  it("says what was read off it, and is matched to the one entry that fits", () => {
    const { ledger, groceries } = imported();
    const waiting = ledger.run(ledger.addProof(robin, receipt("e"))).data;
    expect(waiting.says).toBeNull();
    expect(ledger.run(ledger.proofMatches())).toEqual([]);
    const read = ledger.run(
      ledger.describeProof(robin, waiting.id, says(62_10, "2026-01-04", "Delhaize")),
    );
    expect(read.data.says).toEqual(says(62_10, "2026-01-04", "Delhaize"));
    expect(ledger.run(ledger.proofMatches())).toMatchObject([
      { proof: { id: waiting.id }, entry: { id: groceries.id } },
    ]);

    const matched = ledger.run(ledger.matchProofs(robin, [[waiting.id, groceries.id]]));
    expect(ledger.run(ledger.history(1))[0]!.summary).toBe("Matched a receipt");
    expect(ledger.run(ledger.entry(groceries.id)).proofIds).toEqual([waiting.id]);
    expect(ledger.run(ledger.proofMatches())).toEqual([]);
    expect(ledger.run(ledger.overview()).proofsToMatch).toBe(0);

    ledger.run(ledger.undo(robin, matched.batch!));
    expect(ledger.run(ledger.proofMatches())).toHaveLength(1);
    ledger.run(ledger.undo(robin, read.batch!));
    expect(ledger.run(ledger.proof(waiting.id)).says).toBeNull();
    expect(() => ledger.run(ledger.matchProofs(robin, [["no-such-proof", groceries.id]]))).toThrow(
      "isn't there",
    );
  });

  it("keeps what it said through being removed and sent again", () => {
    const { ledger } = imported();
    const waiting = ledger.run(ledger.addProof(robin, receipt("f"))).data;
    ledger.run(ledger.describeProof(robin, waiting.id, says(62_10, null)));
    ledger.run(ledger.removeProof(robin, waiting.id));
    expect(ledger.run(ledger.addProof(robin, receipt("f"))).data.says).toEqual(says(62_10, null));
  });

  it("isn't guessed where two entries fit, or two receipts want one entry", () => {
    const { ledger, account, groceries } = imported();
    const one = ledger.run(ledger.addProof(robin, receipt("1"))).data;
    ledger.run(ledger.describeProof(robin, one.id, says(4_50, "2026-01-03")));
    // Two coffees that day, and nothing on the receipt to tell them apart.
    expect(ledger.run(ledger.proofMatches())).toEqual([]);

    const two = ledger.run(ledger.addProof(robin, receipt("2"))).data;
    const three = ledger.run(ledger.addProof(robin, receipt("3"))).data;
    ledger.run(ledger.describeProof(robin, two.id, says(62_10, "2026-01-05")));
    expect(ledger.run(ledger.proofMatches())).toHaveLength(1);
    ledger.run(ledger.describeProof(robin, three.id, says(62_10, "2026-01-05")));
    expect(ledger.run(ledger.proofMatches())).toEqual([]);
    ledger.run(ledger.removeProof(robin, three.id));

    // The same amount elsewhere that week: the merchant on the receipt says which.
    ledger.run(
      ledger.importLines(robin, {
        accountId: account.id,
        name: "more.csv",
        format: "csv",
        lines: [line("2026-01-07", -62_10, "COLRUYT ETTERBEEK")],
        key: "import-more",
      }),
    );
    expect(ledger.run(ledger.proofMatches())).toEqual([]);
    ledger.run(ledger.describeProof(robin, two.id, says(62_10, "2026-01-05", "Delhaize SA")));
    expect(ledger.run(ledger.proofMatches())).toMatchObject([{ entry: { id: groceries.id } }]);

    // Not an entry from long before the receipt, nor one that needs no proof.
    ledger.run(ledger.describeProof(robin, two.id, says(62_10, "2026-03-20", "Delhaize")));
    expect(ledger.run(ledger.proofMatches())).toEqual([]);
    ledger.run(ledger.describeProof(robin, two.id, says(62_10, "2026-01-05", "Delhaize")));
    ledger.run(ledger.annotate(robin, { ids: [groceries.id], set: { proofMark: "not_required" } }));
    expect(ledger.run(ledger.proofMatches()).map((m) => m.entry.description)).toEqual([
      "COLRUYT ETTERBEEK",
    ]);
  });
});

describe("money owed", () => {
  it("adds up the entries put on a tab, and what's on one isn't left to categorize", () => {
    const { ledger, account, groceries, salary } = imported();
    const acme = ledger.run(ledger.createTab(robin, { name: "Acme", kind: "reimbursement" })).data;
    expect(acme).toMatchObject({ balances: [], entryCount: 0, lastOn: null, archived: false });
    expect(ledger.run(ledger.overview()).uncategorized).toBe(4);

    // Robin paid 62.10 for work: Acme owes it back.
    const put = ledger.run(
      ledger.annotate(robin, { ids: [groceries.id], set: { tabId: acme.id } }),
    );
    expect(ledger.run(ledger.history(1))[0]!.summary).toBe("Put an entry on Acme");
    expect(ledger.run(ledger.entry(groceries.id)).tabId).toBe(acme.id);
    expect(ledger.run(ledger.tabs())).toMatchObject([
      { balances: [{ currency: "EUR", balanceMinor: 62_10 }], entryCount: 1, lastOn: "2026-01-05" },
    ]);
    expect(ledger.run(ledger.overview()).uncategorized).toBe(3);
    expect(list(ledger, { tab: acme.id }).data.map((e) => e.id)).toEqual([groceries.id]);

    // Acme pays 50 of it back.
    ledger.run(
      ledger.importLines(robin, {
        accountId: account.id,
        name: "february.csv",
        format: "csv",
        lines: [line("2026-02-02", 50_00, "ACME NV EXPENSES")],
        key: "import-february",
      }),
    );
    const [back] = list(ledger, { q: "expenses" }).data;
    ledger.run(ledger.annotate(robin, { ids: [back!.id], set: { tabId: acme.id } }));
    expect(ledger.run(ledger.tabs())[0]).toMatchObject({
      balances: [{ currency: "EUR", balanceMinor: 12_10 }],
      entryCount: 2,
      lastOn: "2026-02-02",
    });

    ledger.run(ledger.undo(robin, put.batch!));
    expect(ledger.run(ledger.tabs())[0]!.balances).toEqual([
      { currency: "EUR", balanceMinor: -50_00 },
    ]);
    expect(ledger.run(ledger.entry(salary.id)).tabId).toBeNull();
    expect(() =>
      ledger.run(ledger.annotate(robin, { ids: [salary.id], set: { tabId: "no-tab" } })),
    ).toThrow("isn't there");
  });

  it("is renamed and archived, and its export says who owes", () => {
    const { ledger, coffee } = imported();
    const loan = ledger.run(ledger.createTab(robin, { name: "Loan to Sam", kind: "loan" }));
    ledger.run(ledger.annotate(robin, { ids: [coffee.id], set: { tabId: loan.data.id } }));
    const edited = ledger.run(
      ledger.updateTab(robin, loan.data.id, { name: "Sam", archived: true }),
    );
    expect(edited.data).toMatchObject({ name: "Sam", archived: true, entryCount: 1 });
    expect(ledger.run(ledger.updateTab(robin, loan.data.id, { name: "Sam" })).batch).toBeNull();
    expect(ledger.run(ledger.exportCsv({ tab: loan.data.id }))).toContain(",Sam,-4.50,EUR,");
    expect(
      ledger.run(ledger.exportAll({ name: "P", kind: "personal", currency: "EUR" })).tabs,
    ).toHaveLength(1);
    // A tab with entries on it can't be taken back: the undo is refused whole.
    const other = ledger.run(ledger.createTab(robin, { name: "Flatmate", kind: "other" }));
    ledger.run(ledger.annotate(robin, { ids: [coffee.id], set: { tabId: other.data.id } }));
    expect(() => ledger.run(ledger.undo(robin, other.batch!))).toThrow("Entries are on it now.");
    expect(ledger.run(ledger.tabs())).toHaveLength(2);
  });
});

describe("exporting", () => {
  it("writes a spreadsheet's rows, a split as a row per part, text never a formula", () => {
    const { ledger, category, groceries, coffee } = imported();
    ledger.run(
      ledger.annotate(robin, {
        ids: [groceries.id],
        set: {
          splits: [
            { categoryId: category("Groceries"), amountMinor: -50_00, note: "" },
            { categoryId: category("Household"), amountMinor: -12_10, note: "" },
          ],
        },
      }),
    );
    ledger.run(ledger.annotate(robin, { ids: [coffee.id], set: { note: '=HYPERLINK("x")' } }));
    const rows = ledger
      .run(ledger.exportCsv({ to: "2026-01-05" }))
      .trim()
      .split("\r\n");
    expect(rows[0]).toBe(
      "Date,Account,Description,Merchant,Counterparty,Counterparty account,Reference,Category,Owed,Amount,Currency,Note,Tags,Source,Id",
    );
    expect(rows).toHaveLength(5);
    expect(rows.filter((r) => r.includes("DELHAIZE")).map((r) => r.split(",")[9])).toEqual([
      "-50.00",
      "-12.10",
    ]);
    expect(rows.join("\n")).toContain(`"'=HYPERLINK(""x"")"`);
    expect(rows.join("\n")).toContain("Food: Groceries");
  });

  it("writes the whole workspace, its history included", () => {
    const { ledger } = imported();
    const all = ledger.run(
      ledger.exportAll({ name: "Personal", kind: "personal", currency: "EUR" }),
    );
    expect(all.entries).toHaveLength(4);
    expect(all.accounts).toHaveLength(1);
    expect(all.changes.map((c) => c.kind)).toEqual(["account", "import"]);
  });
});

describe("the API", () => {
  const request = (more: Partial<LedgerRequest>): LedgerRequest => ({
    method: "GET",
    path: ["overview"],
    query: new URLSearchParams(),
    body: undefined,
    actor: robin,
    role: "owner",
    workspace: { name: "Personal", kind: "personal", currency: "EUR" },
    ...more,
  });

  it("seeds a new workspace's categories and answers", () => {
    const ledger = memoryLedger(memorySql());
    expect(ledger.run(handleLedgerRequest(ledger, request({})))).toMatchObject({
      status: 200,
      body: { data: { accounts: [], uncategorized: 0 } },
    });
    expect(ledger.run(ledger.categories()).some((c) => c.name === "Groceries")).toBe(true);
  });

  it("lets a viewer read and nothing else", () => {
    const ledger = memoryLedger(memorySql());
    const post = request({ method: "POST", path: ["accounts"], role: "viewer", body: {} });
    expect(ledger.run(handleLedgerRequest(ledger, post)).status).toBe(403);
    expect(ledger.run(handleLedgerRequest(ledger, request({ role: "viewer" }))).status).toBe(200);
  });

  it("says what was wrong with a request", () => {
    const ledger = memoryLedger(memorySql());
    const bad = request({ method: "POST", path: ["accounts"], body: { name: "", kind: "bank" } });
    expect(ledger.run(handleLedgerRequest(ledger, bad))).toMatchObject({
      status: 400,
      body: {
        error: {
          code: "invalid",
          message: "name: Too small: expected string to have >=1 characters",
        },
      },
    });
    expect(
      ledger.run(handleLedgerRequest(ledger, request({ path: ["entries", "nope"] }))).status,
    ).toBe(404);
    expect(ledger.run(handleLedgerRequest(ledger, request({ path: ["nope"] }))).status).toBe(404);
  });

  it("answers an export as a file", () => {
    const { ledger } = imported();
    const answer = ledger.run(
      handleLedgerRequest(
        ledger,
        request({ path: ["export"], query: new URLSearchParams({ format: "csv" }) }),
      ),
    );
    expect(answer).toMatchObject({ file: { name: "personal.csv" } });
  });
});

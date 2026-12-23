import { API_VERSION, DEFAULT_API_URL } from "@otter/contracts/accounting";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { DatabaseSync } from "node:sqlite";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { drainWrites, setTestHost, testHttpClient, setTestHttpClient } from "@otter/core/testing";
import { utf8Decode, utf8Encode } from "@otter/core/extension-kit";
import { installFakeAccounting } from "../index.ts";

import * as accounting from "../../core/accounting.ts";

let online = true;

vi.mock("@otter/core/extension-kit", async (original) => ({
  ...(await original<typeof import("@otter/core/extension-kit")>()),
  getOtterUser: () => ({ id: "demo-user", name: "Robin Otter", email: "demo@otter.example" }),
  relayRequest: () =>
    Effect.map(Clock.currentTimeMillis, (now) => ({
      token: "demo-accounting",
      expiresAt: now + 3_600_000,
    })),
}));

const files = new Map<string, Uint8Array>();
const secrets = new Map<string, string>();
const saved: { name: string; text: string }[] = [];
const db = new DatabaseSync(":memory:");
const platform = {
  database: () => db,
  files: {
    read: async (path: string) => files.get(path) ?? null,
    write: async (path: string, data: Uint8Array | string) =>
      void files.set(path, typeof data === "string" ? utf8Encode(data) : data),
    remove: async (path: string) => void files.delete(path),
    list: async (dir: string) =>
      [...files.keys()]
        .filter((path) => path.startsWith(`${dir}/`))
        .map((path) => ({ name: path.slice(dir.length + 1), size: 1, modifiedAt: 0 })),
  },
  secrets: {
    get: async (name: string) => secrets.get(name) ?? null,
    set: async (name: string, value: string) => void secrets.set(name, value),
    delete: async (name: string) => void secrets.delete(name),
  },
  userFiles: {
    save: async (name: string, bytes: Uint8Array) => {
      saved.push({ name, text: utf8Decode(bytes) });
      return true;
    },
  },
  broadcast: () => {},
};

beforeAll(() => {
  setTestHost(platform as never);
  const made = installFakeAccounting(platform);
  setTestHttpClient(
    testHttpClient((input, init) =>
      online ? made(input, init) : Promise.reject(new TypeError("fetch failed")),
    ),
  );
  return () => setTestHttpClient();
});

const PERSONAL = "ws-personal";

describe("the made-up Otter Accounting", () => {
  it("has a Personal and a Holding workspace, each with its own accounts", async () => {
    expect(
      (await Effect.runPromise(accounting.workspaces())).map((w) => [w.name, w.kind, w.role]),
    ).toEqual([
      ["Personal", "personal", "owner"],
      ["Holding", "holding", "owner"],
    ]);
    const personal = await Effect.runPromise(accounting.overview(PERSONAL));
    expect(personal.accounts.map((a) => [a.name, a.kind])).toEqual([
      ["Main account", "bank"],
      ["Savings", "savings"],
      ["Revolut", "card"],
      ["Wallet", "cash"],
    ]);
    expect(personal.uncategorized).toBeGreaterThan(0);
    expect(personal.transfersToPair).toBeGreaterThan(0);
    const paired = await Effect.runPromise(
      accounting.entries(PERSONAL, { transfers: "only", limit: 1 }),
    );
    expect(paired.totals[0]!.transfers).toBeGreaterThan(20);
    const holding = await Effect.runPromise(accounting.overview("ws-holding"));
    expect(holding.accounts.map((a) => a.institution)).toEqual(["KBC"]);
  });

  it("answers the ledger's own queries", async () => {
    const salary = await Effect.runPromise(accounting.entries(PERSONAL, { q: "salary", limit: 3 }));
    expect(salary.data).toHaveLength(3);
    expect(salary.totals[0]).toMatchObject({ currency: "EUR", outMinor: 0 });
    expect(salary.data[0]).toMatchObject({ amountMinor: 3_450_00, merchant: "Acme" });
    const detail = await Effect.runPromise(accounting.entry(PERSONAL, salary.data[0]!.id));
    expect(detail.importName).toMatch(/^n26-\d{4}-\d{2}\.csv$/);
  });

  it("keeps the lists it saw, and not the searches", async () => {
    await Effect.runPromise(accounting.overview(PERSONAL));
    await Effect.runPromise(drainWrites);
    expect(await Effect.runPromise(accounting.saved("overview", PERSONAL))).toMatchObject({
      data: { data: { accounts: expect.any(Array) } },
    });
    expect(
      await Effect.runPromise(accounting.saved("entries", PERSONAL, { q: "salary", limit: 3 })),
    ).toBeNull();
  });

  it("categorizes, and takes it back", async () => {
    const before = (await Effect.runPromise(accounting.overview(PERSONAL))).uncategorized;
    const [first] = (
      await Effect.runPromise(accounting.entries(PERSONAL, { category: "none", limit: 1 }))
    ).data;
    const groceries = (await Effect.runPromise(accounting.categories(PERSONAL))).find(
      (c) => c.name === "Groceries",
    )!;
    const done = await Effect.runPromise(
      accounting.annotate(PERSONAL, [first!.id], { categoryId: groceries.id }),
    );
    expect((await Effect.runPromise(accounting.overview(PERSONAL))).uncategorized).toBe(before - 1);
    if (!done.batch) throw new Error("The edit must provide an undo batch.");
    await Effect.runPromise(accounting.undo(PERSONAL, done.batch));
    expect((await Effect.runPromise(accounting.overview(PERSONAL))).uncategorized).toBe(before);
  });

  it("holds a cash entry made offline, and sends it once when it's back", async () => {
    const wallet = (await Effect.runPromise(accounting.overview(PERSONAL))).accounts.find(
      (a) => a.kind === "cash",
    )!;
    const input = {
      accountId: wallet.id,
      bookedOn: "2026-12-01",
      amountMinor: -4_20,
      description: "Waffle",
      key: "offline-waffle-1",
    };
    online = false;
    expect(await Effect.runPromise(accounting.addEntry(PERSONAL, input))).toMatchObject({
      waiting: true,
    });
    expect(await Effect.runPromise(accounting.addEntry(PERSONAL, input))).toMatchObject({
      waiting: true,
    });
    expect(
      (await Effect.runPromise(accounting.waiting(PERSONAL))).map((w) => w.input.description),
    ).toEqual(["Waffle"]);
    online = true;
    await Effect.runPromise(accounting.flush);
    expect(await Effect.runPromise(accounting.waiting(PERSONAL))).toEqual([]);
    expect(
      (await Effect.runPromise(accounting.entries(PERSONAL, { q: "waffle" }))).data,
    ).toHaveLength(1);
    // Sent again by a retry, it's still one entry.
    expect((await Effect.runPromise(accounting.addEntry(PERSONAL, input))).batch).toBeNull();
    expect(
      (await Effect.runPromise(accounting.entries(PERSONAL, { q: "waffle" }))).data,
    ).toHaveLength(1);
  });

  it("connects a bank to the account it is the bank of, and brings today's lines once", async () => {
    const before = (await Effect.runPromise(accounting.overview(PERSONAL))).accounts.find(
      (a) => a.institution === "N26",
    )!;
    await expect(Effect.runPromise(accounting.banks(PERSONAL, "DE"))).rejects.toThrow(
      "Enable Banking application first",
    );
    expect(
      await Effect.runPromise(
        accounting.setBankApplication({
          appId: "made-up-application",
          privateKey: `-----BEGIN PRIVATE KEY-----${"k".repeat(300)}-----END PRIVATE KEY-----`,
        }),
      ),
    ).toMatchObject({ appId: "made-up-application" });
    expect(
      (await Effect.runPromise(accounting.banks(PERSONAL, "DE"))).map((b) => b.name),
    ).toContain("N26");
    const made = await Effect.runPromise(
      accounting.connectBank(PERSONAL, { bank: { name: "N26", country: "DE" } }),
    );
    expect(made.url).toBeNull();
    expect(made.feeds).toMatchObject([
      {
        accountId: before.id,
        status: "connected",
        pending: [{ description: "Card payment, pending" }],
      },
    ]);
    const after = async () =>
      (await Effect.runPromise(accounting.overview(PERSONAL))).accounts.find(
        (a) => a.id === before.id,
      )!.entryCount;
    expect(await after()).toBe(before.entryCount + 2);
    await Effect.runPromise(accounting.syncFeeds(PERSONAL));
    expect(await after()).toBe(before.entryCount + 2);
    // Brought once, it serves every workspace the account owns; taken away, its connections end.
    expect((await Effect.runPromise(accounting.banks("ws-holding", "BE"))).length).toBeGreaterThan(
      0,
    );
    expect(await Effect.runPromise(accounting.removeBankApplication())).toMatchObject({
      appId: null,
    });
    expect(await Effect.runPromise(accounting.feeds(PERSONAL))).toEqual([]);
    await expect(Effect.runPromise(accounting.banks("ws-holding", "BE"))).rejects.toThrow(
      "application first",
    );
  });

  it("keeps a proof once, on its entry, and opens its file", async () => {
    const [entry] = (
      await Effect.runPromise(accounting.entries(PERSONAL, { q: "delhaize", limit: 1 }))
    ).data;
    const file = {
      name: "receipt.pdf",
      type: "application/pdf",
      bytes: utf8Encode("%PDF a receipt"),
    };
    const added = await Effect.runPromise(
      accounting.addProof(PERSONAL, file, { entryId: entry!.id }),
    );
    expect(added.data).toMatchObject({
      name: "receipt.pdf",
      size: 14,
      entries: 1,
      source: "upload",
    });
    expect((await Effect.runPromise(accounting.entry(PERSONAL, entry!.id))).proofIds).toEqual([
      added.data.id,
    ]);
    const again = await Effect.runPromise(
      accounting.addProof(PERSONAL, { ...file, name: "again.pdf" }),
    );
    expect(again.data.id).toBe(added.data.id);
    expect(
      (await Effect.runPromise(accounting.proofs(PERSONAL, true))).map((p) => p.id),
    ).not.toContain(added.data.id);

    const opened: { name: string; text: string }[] = [];
    Object.assign(platform.userFiles, {
      open: async (name: string, bytes: Uint8Array) =>
        void opened.push({ name, text: utf8Decode(bytes) }),
    });
    await Effect.runPromise(accounting.openProof(PERSONAL, added.data.id, added.data.name));
    expect(opened).toEqual([{ name: "receipt.pdf", text: "%PDF a receipt" }]);
  });

  it("matches a waiting receipt, once read, to its entry", async () => {
    const waiting = await Effect.runPromise(accounting.proofs(PERSONAL, true));
    expect(waiting.map((p) => Boolean(p.says))).toEqual([false, true]);
    const [match] = await Effect.runPromise(accounting.proofMatches(PERSONAL));
    expect(match!.entry.amountMinor).toBe(-match!.proof.says!.amountMinor);

    const unread = waiting.find((p) => !p.says)!;
    const [dinner] = (
      await Effect.runPromise(accounting.entries(PERSONAL, { q: "chez leon", limit: 1 }))
    ).data;
    await Effect.runPromise(
      accounting.describeProof(PERSONAL, unread.id, {
        amountMinor: -dinner!.amountMinor,
        currency: "EUR",
        issuedOn: dinner!.bookedOn,
      }),
    );
    const matches = await Effect.runPromise(accounting.proofMatches(PERSONAL));
    expect(matches.map((m) => m.entry.id)).toContain(dinner!.id);
    const done = await Effect.runPromise(
      accounting.matchProofs(
        PERSONAL,
        matches.map((m) => [m.proof.id, m.entry.id]),
      ),
    );
    expect(done.data.matched).toBe(2);
    expect((await Effect.runPromise(accounting.overview(PERSONAL))).proofsToMatch).toBe(0);
    expect((await Effect.runPromise(accounting.entry(PERSONAL, dinner!.id))).proofIds).toEqual([
      unread.id,
    ]);
  });

  it("forecasts from what recurs in the made-up ledger", async () => {
    const forecast = await Effect.runPromise(accounting.forecast(PERSONAL));
    const names = forecast.recurring.map((r) => r.name);
    expect(names).toEqual(expect.arrayContaining(["Acme", "Netflix", "Spotify"]));
    const salary = forecast.recurring.find((r) => r.name === "Acme")!;
    const main = forecast.accounts.find((a) => a.accountId === salary.accountId)!;
    expect(main.payday).toMatchObject({ name: "Acme", amountMinor: salary.amountMinor });
    expect(main.shortOn).toBeNull();

    await Effect.runPromise(accounting.setRecurring(PERSONAL, salary.id, true));
    const without = await Effect.runPromise(accounting.forecast(PERSONAL));
    expect(without.expected.some((e) => e.recurringId === salary.id)).toBe(false);
    await Effect.runPromise(accounting.setRecurring(PERSONAL, salary.id, false));
  });

  it("keeps what is owed, and takes an entry on and off a tab", async () => {
    const [acme] = await Effect.runPromise(accounting.tabs(PERSONAL));
    expect(acme).toMatchObject({
      name: "Acme",
      kind: "reimbursement",
      balances: [{ currency: "EUR", balanceMinor: 396_60 }],
      entryCount: 4,
    });
    const [holding] = await Effect.runPromise(accounting.tabs("ws-holding"));
    expect(holding!.balances[0]!.balanceMinor).toBeGreaterThan(0);

    const [ticket] = (
      await Effect.runPromise(accounting.entries(PERSONAL, { q: "sncb", limit: 1 }))
    ).data;
    await Effect.runPromise(accounting.annotate(PERSONAL, [ticket!.id], { tabId: acme!.id }));
    expect((await Effect.runPromise(accounting.tabs(PERSONAL)))[0]!.balances[0]!.balanceMinor).toBe(
      396_60 - ticket!.amountMinor,
    );
    expect(
      (
        await Effect.runPromise(accounting.entries(PERSONAL, { tab: acme!.id, limit: 50 }))
      ).data.map((e) => e.id),
    ).toContain(ticket!.id);
    await Effect.runPromise(accounting.annotate(PERSONAL, [ticket!.id], { tabId: null }));
    const friend = await Effect.runPromise(
      accounting.createTab(PERSONAL, { name: "Sam", kind: "other" }),
    );
    expect(
      (await Effect.runPromise(accounting.updateTab(PERSONAL, friend.data.id, { archived: true })))
        .data,
    ).toMatchObject({ name: "Sam", archived: true });
  });

  it("saves an export where the user chooses", async () => {
    expect(await Effect.runPromise(accounting.exportFile("ws-holding", { format: "csv" }))).toBe(
      true,
    );
    expect(saved[0]!.name).toBe("holding.csv");
    expect(saved[0]!.text).toContain("KBC BUSINESS PACK MONTHLY FEE");
  });

  it("makes a workspace and deletes it with its ledger", async () => {
    const made = await Effect.runPromise(
      accounting.createWorkspace({ name: "Flat", kind: "personal" }),
    );
    expect((await Effect.runPromise(accounting.overview(made.id))).accounts).toEqual([]);
    await Effect.runPromise(accounting.deleteWorkspace(made.id));
    await expect(Effect.runPromise(accounting.overview(made.id))).rejects.toThrow("isn't there");
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'fake_ledger_3_%'").get(),
    ).toEqual({ n: 0 });
  });
});

it("keeps a second fake host's workspace edits in its own files", async () => {
  const before = await Effect.runPromise(accounting.workspaces());
  const write = vi.fn(async () => {});
  const other = installFakeAccounting({
    ...platform,
    files: { ...platform.files, write },
  });
  const response = await other(`${DEFAULT_API_URL}/api/${API_VERSION}/workspaces/${PERSONAL}`, {
    method: "PATCH",
    headers: { authorization: "Bearer demo-accounting", "content-type": "application/json" },
    body: JSON.stringify({ name: "Other host" }),
  });
  expect(await response.json()).toMatchObject({ data: { name: "Other host" } });
  expect(write).toHaveBeenCalledOnce();
  expect(await Effect.runPromise(accounting.workspaces())).toEqual(before);
});

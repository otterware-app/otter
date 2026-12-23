import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { DatabaseSync } from "node:sqlite";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { setTestHost, testHttpClient, setTestHttpClient } from "@otter/core/testing";
import { utf8Decode, utf8Encode, type AgentTool } from "@otter/core/extension-kit";
import { installFakeAccounting } from "../index.ts";

import { accountingTools } from "../../core/tools.ts";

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
const db = new DatabaseSync(":memory:");
const platform = {
  database: () => db,
  files: {
    read: async (path: string) => files.get(path) ?? null,
    write: async (path: string, data: Uint8Array | string) =>
      void files.set(path, typeof data === "string" ? utf8Encode(data) : data),
    remove: async (path: string) => void files.delete(path),
    list: async () => [],
  },
  secrets: {
    get: async (name: string) => secrets.get(name) ?? null,
    set: async (name: string, value: string) => void secrets.set(name, value),
    delete: async (name: string) => void secrets.delete(name),
  },
  broadcast: () => {},
};

beforeAll(() => {
  setTestHost(platform as never);
  setTestHttpClient(testHttpClient(installFakeAccounting(platform)));
  return () => setTestHttpClient();
});

const asked: string[] = [];
const kept: { name: string; text: string }[] = [];
const context = {
  caller: {
    mode: () => "approval-required",
    turn: () => null,
    files: {
      save: (name: string, bytes: Uint8Array) =>
        Effect.sync(() => {
          kept.push({ name, text: utf8Decode(bytes) });
          return `/tmp/${name}`;
        }),
      read: () => Effect.fail(new Error("not read here")),
    },
  },
  confirm: (detail: string) =>
    Effect.sync(() => {
      asked.push(detail);
    }),
} as unknown as Parameters<AgentTool["run"]>[1];

const run = <T>(name: string, args: Record<string, unknown> = {}) =>
  Effect.runPromise(
    accountingTools.find((tool) => tool.name === name)!.run(args, context),
  ) as Promise<T>;

type Listed = {
  workspace: string;
  accounts: { name: string; balanceMinor: number }[];
  moneyOwed: { name: string; balances: { balanceMinor: number }[] }[];
}[];
type Found = { totals: unknown[]; entries: { description: string; owed?: string }[] };
type Forecast = {
  recurring: { name: string; cadence: string }[];
  accounts: { account: string; leftMinor: number | null }[];
  expected: { on: string }[];
};
type Receipts = {
  receipts: { receiptId: string; name: string; says: unknown; entry?: { amountMinor: number } }[];
};

describe("the agents' tools, on the made-up ledger", () => {
  it("only the one that notes a receipt changes anything", () => {
    expect(accountingTools.filter((tool) => !tool.readOnly).map((tool) => tool.name)).toEqual([
      "describe_receipt",
    ]);
  });

  it("list the workspaces with their accounts and who owes what", async () => {
    const listed = await run<Listed>("list_ledger_accounts");
    expect(listed.map((w) => w.workspace)).toEqual(["Personal", "Holding"]);
    expect(listed[0]!.accounts.map((a) => a.name)).toContain("Main account");
    expect(listed[0]!.moneyOwed).toMatchObject([
      { name: "Acme", balances: [{ balanceMinor: 396_60 }] },
    ]);
  });

  it("search one workspace's entries, and ask which when there are several", async () => {
    await expect(run("search_ledger_entries", { query: "thalys" })).rejects.toThrow(
      '"workspace" is required',
    );
    const found = await run<Found>("search_ledger_entries", {
      workspace: "personal",
      owed: "Acme",
    });
    expect(found.entries).toHaveLength(4);
    expect(found.entries.every((e) => e.owed === "Acme")).toBe(true);
    await expect(
      run("search_ledger_entries", { workspace: "Personal", category: "No such" }),
    ).rejects.toThrow('No category "No such"');
  });

  it("give the forecast with accounts by name", async () => {
    const forecast = await run<Forecast>("get_ledger_forecast", { workspace: "Personal" });
    expect(forecast.recurring.map((r) => r.name)).toContain("Netflix");
    expect(forecast.accounts.find((a) => a.account === "Main account")!.leftMinor).toBeGreaterThan(
      0,
    );
    expect(forecast.expected.length).toBeGreaterThan(5);
  });

  it("read a waiting receipt and note what it says, after asking", async () => {
    const before = await run<Receipts>("list_receipts_to_match", { workspace: "Personal" });
    const unread = before.receipts.find((r) => r.says === null)!;
    expect(unread.entry).toBeUndefined();

    const file = await run<{ path: string; filename: string }>("get_receipt", {
      workspace: "Personal",
      receiptId: unread.receiptId,
    });
    expect(file.path).toBe(`/tmp/${unread.name}`);
    const total = /Total paid: € ([\d.]+)/.exec(kept[0]!.text)![1]!;

    const noted = await run<{ entry: { amountMinor: number } | null }>("describe_receipt", {
      workspace: "Personal",
      receiptId: unread.receiptId,
      amountMinor: Math.round(Number(total) * 100),
      currency: "eur",
      issuedOn: /Receipt of (\d{4}-\d{2}-\d{2})/.exec(kept[0]!.text)![1],
      merchant: "Chez Léon",
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain(`${unread.name} says`);
    expect(noted.entry!.amountMinor).toBe(-Math.round(Number(total) * 100));
    const after = await run<Receipts>("list_receipts_to_match", { workspace: "Personal" });
    expect(after.receipts.every((r) => r.says !== null && r.entry !== undefined)).toBe(true);

    await expect(
      run("describe_receipt", { receiptId: "no-such", amountMinor: 100, currency: "EUR" }),
    ).rejects.toThrow();
    await expect(
      run("describe_receipt", {
        workspace: "Personal",
        receiptId: unread.receiptId,
        amountMinor: -5,
        currency: "EUR",
      }),
    ).rejects.toThrow();
    expect(asked).toHaveLength(1);
  });
});

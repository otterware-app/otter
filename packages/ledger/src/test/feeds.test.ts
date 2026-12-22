import * as S from "effect/Schema";
import { evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";
import {
  entryQuerySchema,
  type Actor,
  type ConnectBankResponse,
  type Feed,
  type ImportLine,
  type PendingLine,
} from "@otter/contracts/accounting";

import {
  ConsentExpired,
  acceptBankApplication,
  endFeeds,
  handleFeedRequest,
  syncFeeds,
  type BankHost,
  type BankProvider,
  type StoredBankApplication,
} from "../feeds.ts";

import { memoryLedger, memorySql } from "./sqlite.ts";
const readEntryQuery = S.decodeUnknownSync(entryQuerySchema);

const robin: Actor = { id: "robin", name: "Robin" };
const DAY = 86_400_000;
const START = Date.UTC(2026, 5, 1);

/** A bank that answers from what the test puts in it. */
function scriptedBank(redirects = false) {
  const bank = {
    booked: [] as ImportLine[],
    pending: [] as PendingLine[],
    asked: [] as { from: string; first: boolean }[],
    ended: [] as string[],
    failure: null as Error | null,
    consents: 0,
    refuses: false,
    /** The application can't be used: its provider can't be made. */
    down: false,
    /** Called as the bank is asked for an account's lines. */
    whenAsked: null as (() => void) | null,
    /** The consent also covers a savings account. */
    savingsToo: false,
  };
  const provider: BankProvider = {
    banks: () =>
      evaluate(() => {
        if (bank.refuses) throw new Error("Unknown application.");
        return [{ name: "N26", country: "DE", logo: null }];
      }),
    startConsent: ({ state }) =>
      Effect.succeed(
        redirects ? { url: `https://bank.example/consent?state=${state}` } : { code: "code-1" },
      ),
    finishConsent: () =>
      Effect.sync(() => ({
        session: `session-${++bank.consents}`,
        validUntil: START + 90 * DAY,
        accounts: [
          {
            uid: `uid-${bank.consents}`,
            hash: "hash-main",
            iban: "DE89 3704 0044 0532 0130 00",
            name: "Main account",
            currency: "EUR",
            kind: "bank" as const,
          },
          ...(bank.savingsToo
            ? [
                {
                  uid: "uid-savings",
                  hash: "hash-savings",
                  iban: "DE02 1203 0000 0000 2020 51",
                  name: "Savings",
                  currency: "EUR",
                  kind: "savings" as const,
                },
              ]
            : []),
        ],
      })),
    lines: ({ from, first }) =>
      evaluate(() => {
        bank.whenAsked?.();
        bank.asked.push({ from, first });
        if (bank.failure) throw bank.failure;
        return { booked: bank.booked.filter((l) => l.bookedOn >= from), pending: bank.pending };
      }),
    endConsent: (session) => Effect.sync(() => void bank.ended.push(session)),
  };
  const host: BankHost = {
    redirectUrl: "https://accounting.example/api/feeds/callback",
    seal: (owner, key) => Effect.succeed(`sealed(${owner}, ${key.length})`),
    provider: () =>
      evaluate(() => {
        if (bank.down) throw new Error("The application's key can't be read.");
        return provider;
      }),
  };
  return { bank, provider, host };
}

const APPLICATION: StoredBankApplication = {
  appId: "app-robin",
  sealedKey: "sealed",
  owner: "robin",
};
const KEY = `-----BEGIN PRIVATE KEY-----\n${"k".repeat(300)}\n-----END PRIVATE KEY-----`;

function setup(redirects = false, application = true, sql = memorySql()) {
  let n = 0;
  let now = START;
  const ledger = memoryLedger(sql, { id: () => `id-${++n}`, now: () => now });
  const scripted = scriptedBank(redirects);
  const own: StoredBankApplication | null = application ? APPLICATION : null;
  const call = async <T>(
    method: string,
    path: string[],
    body?: unknown,
    role: "owner" | "editor" = "owner",
  ) => {
    const answer = await Effect.runPromise(
      ledger.provide(
        handleFeedRequest(ledger, scripted.host, {
          method,
          path,
          query: new URLSearchParams(),
          body,
          actor: robin,
          role,
          workspace: { name: "Personal", kind: "personal", currency: "EUR" },
          state: "state-1",
          now,
          application: own,
        }),
      ),
    );
    return answer as { status: number; body: { data: T; error?: { message: string } } };
  };
  const entries = () => ledger.run(ledger.entries(readEntryQuery({}))).data;
  return {
    ledger,
    ...scripted,
    call,
    entries,
    later: (ms: number) => (now += ms),
    time: () => now,
  };
}

const line = (bookedOn: string, amountMinor: number, description: string, externalId: string) => ({
  bookedOn,
  amountMinor,
  description,
  externalId,
});

describe("connecting a bank", () => {
  it("makes the account, brings its history and says how the sync went", async () => {
    const { bank, call, ledger, entries } = setup();
    bank.booked = [
      line("2026-05-28", 3200_00, "Salary", "ref-1"),
      line("2026-05-30", -42_10, "DELHAIZE", "ref-2"),
    ];
    const hold = {
      bookedOn: null,
      amountMinor: -9_90,
      currency: "EUR",
      description: "Card hold",
      future: { id: "extra" },
    };
    bank.pending = [hold];
    const done = await call<ConnectBankResponse>("POST", ["feeds"], {
      bank: { name: "N26", country: "DE" },
    });
    expect(done.status).toBe(201);
    expect(done.body.data.url).toBeNull();
    expect(done.body.data.feeds).toMatchObject([
      {
        bank: { name: "N26", country: "DE" },
        status: "connected",
        error: null,
        historyFrom: "2026-05-28",
        pending: [hold],
      },
    ]);
    expect(bank.asked).toEqual([{ from: "2025-06-01", first: true }]);
    expect(ledger.run(ledger.accounts())).toMatchObject([
      { name: "Main account", institution: "N26", balanceMinor: 3157_90, entryCount: 2 },
    ]);
    expect(entries().map((e) => e.description)).toEqual(["DELHAIZE", "Salary"]);
    expect(ledger.run(ledger.history(1))[0]!.summary).toBe("Imported 2 entries from N26");
    // What the provider calls the consent never leaves the ledger.
    expect(JSON.stringify(done.body)).not.toContain("session-1");
  });

  it("feeds the account that has the bank account's IBAN", async () => {
    const { call, ledger } = setup();
    const mine = ledger.run(
      ledger.createAccount(robin, {
        name: "Everyday",
        kind: "bank" as const,
        currency: "EUR",
        institution: null,
        number: "DE89370400440532013000",
        openingMinor: 0,
      }),
    ).data;
    const done = await call<ConnectBankResponse>("POST", ["feeds"], {
      bank: { name: "N26", country: "DE" },
    });
    expect(done.body.data.feeds[0]!.accountId).toBe(mine.id);
    expect(ledger.run(ledger.accounts())).toHaveLength(1);
  });

  it("refuses an account of yours in another currency than the bank's", async () => {
    const { call, ledger } = setup();
    ledger.run(
      ledger.createAccount(robin, {
        name: "Dollars",
        kind: "bank" as const,
        currency: "USD",
        institution: null,
        number: "DE89370400440532013000",
        openingMinor: 0,
      }),
    );
    const refused = await call<ConnectBankResponse>("POST", ["feeds"], {
      bank: { name: "N26", country: "DE" },
    });
    expect(refused.status).toBe(400);
    expect(refused.body.error!.message).toBe(
      "Dollars is in USD, and the bank's account is in EUR.",
    );
    expect(ledger.run(ledger.feeds())).toEqual([]);
  });

  it("feeds none of a consent's accounts when one is in another currency", async () => {
    const { bank, call, ledger } = setup();
    bank.savingsToo = true;
    ledger.run(
      ledger.createAccount(robin, {
        name: "Dollar savings",
        kind: "savings",
        currency: "USD",
        institution: null,
        number: "DE02120300000000202051",
        openingMinor: 0,
      }),
    );
    const refused = await call<ConnectBankResponse>("POST", ["feeds"], {
      bank: { name: "N26", country: "DE" },
    });
    expect(refused.status).toBe(400);
    expect(ledger.run(ledger.feeds())).toEqual([]);
    expect(ledger.run(ledger.accounts()).map((a) => a.name)).toEqual(["Dollar savings"]);
  });

  it("disconnects even when the bank's side can't be reached to end it", async () => {
    const { bank, call } = setup();
    const done = await call<ConnectBankResponse>("POST", ["feeds"], {
      bank: { name: "N26", country: "DE" },
    });
    bank.down = true;
    const left = await call<Feed[]>("DELETE", ["feeds", done.body.data.feeds[0]!.id]);
    expect(left.status).toBe(200);
    expect(left.body.data).toEqual([]);
  });

  it("ends a consent that feeds two accounts with the last of them", async () => {
    const { bank, call, ledger } = setup();
    bank.savingsToo = true;
    // Both accounts are connected before the bank is first waited on.
    const connected: number[] = [];
    bank.whenAsked = () => void connected.push(ledger.run(ledger.feeds()).length);
    const done = await call<ConnectBankResponse>("POST", ["feeds"], {
      bank: { name: "N26", country: "DE" },
    });
    const [main, savings] = done.body.data.feeds;
    expect(done.body.data.feeds).toHaveLength(2);
    expect(connected).toEqual([2, 2]);
    await call<Feed[]>("DELETE", ["feeds", main!.id]);
    expect(bank.ended).toEqual([]);
    const left = await call<Feed[]>("DELETE", ["feeds", savings!.id]);
    expect(left.body.data).toEqual([]);
    expect(bank.ended).toEqual(["session-1"]);
  });

  it("answers where to give consent when the bank must be visited, and completes it after", async () => {
    const { call, bank, ledger } = setup(true);
    const started = await call<ConnectBankResponse>("POST", ["feeds"], {
      bank: { name: "N26", country: "DE" },
    });
    expect(started.body.data).toEqual({
      url: "https://bank.example/consent?state=state-1",
      feeds: [],
    });
    expect(ledger.run(ledger.feeds())).toEqual([]);
    bank.booked = [line("2026-05-30", -42_10, "DELHAIZE", "ref-2")];
    const done = await call<Feed[]>("POST", ["feeds", "complete"], {
      code: "from-the-bank",
      bank: { name: "N26", country: "DE" },
    });
    expect(done.body.data).toMatchObject([{ status: "connected" }]);
  });
});

describe("the owner's own application", () => {
  it("is asked for before any bank can be connected, of whoever can bring it", async () => {
    const { call, ledger, host, time } = setup(false, false);
    for (const [method, path] of [
      ["GET", ["banks"]],
      ["POST", ["feeds"]],
    ] as const) {
      const refused = await call(method, [...path], { bank: { name: "N26", country: "DE" } });
      expect(refused).toMatchObject({
        status: 409,
        body: { error: { message: "Add your Enable Banking application first." } },
      });
    }
    expect((await call("GET", ["banks"], undefined, "editor")).body.error?.message).toBe(
      "This workspace's owner hasn't added their Enable Banking application yet.",
    );
    // The schedule has nothing to sync, and says nothing.
    await Effect.runPromise(ledger.provide(syncFeeds(ledger, host, null, robin, time())));
  });

  it("is accepted once Enable Banking takes it, its key sealed for the account that brings it", async () => {
    const { bank, host } = setup(false, false);
    bank.refuses = true;
    await expect(
      Effect.runPromise(
        acceptBankApplication(host, "robin", { appId: "app-robin-1", privateKey: KEY }),
      ),
    ).rejects.toThrow("Enable Banking didn't accept that application. Unknown application.");
    bank.refuses = false;
    expect(
      await Effect.runPromise(
        acceptBankApplication(host, "robin", { appId: "app-robin-1", privateKey: KEY }),
      ),
    ).toEqual({
      appId: "app-robin-1",
      sealedKey: `sealed(robin, ${KEY.length})`,
      owner: "robin",
    });
    await expect(
      Effect.runPromise(acceptBankApplication(host, "robin", { appId: "x", privateKey: "" })),
    ).rejects.toThrow();
  });

  it("ends every connection made with it when it goes, and keeps their entries", async () => {
    const { bank, call, ledger, host, entries } = setup();
    bank.booked = [
      { bookedOn: "2026-05-30", amountMinor: -42_10, description: "DELHAIZE", externalId: "r" },
    ];
    await call("POST", ["feeds"], { bank: { name: "N26", country: "DE" } });
    expect(ledger.run(ledger.feeds())).toHaveLength(1);
    await Effect.runPromise(ledger.provide(endFeeds(ledger, host, APPLICATION)));
    expect(bank.ended).toEqual(["session-1"]);
    expect(ledger.run(ledger.feeds())).toEqual([]);
    expect(entries()).toHaveLength(1);
  });
});

describe("syncing", () => {
  async function connected() {
    const made = setup();
    made.bank.booked = [line("2026-05-30", -42_10, "DELHAIZE", "ref-2")];
    await made.call("POST", ["feeds"], { bank: { name: "N26", country: "DE" } });
    return made;
  }

  it("asks again for the last days and adds only what is new", async () => {
    const { bank, ledger, host, entries, later, time } = await connected();
    later(6 * 60 * 60_000);
    bank.booked.push(line("2026-06-01", -3_50, "Coffee", "ref-3"));
    await Effect.runPromise(ledger.provide(syncFeeds(ledger, host, APPLICATION, robin, time())));
    await Effect.runPromise(ledger.provide(syncFeeds(ledger, host, APPLICATION, robin, time())));
    expect(bank.asked.slice(1)).toEqual([
      { from: "2026-05-25", first: false },
      { from: "2026-05-25", first: false },
    ]);
    expect(entries().map((e) => e.description)).toEqual(["Coffee", "DELHAIZE"]);
    expect(ledger.run(ledger.feeds())[0]).toMatchObject({
      status: "connected",
      historyFrom: "2026-05-30",
    });
  });

  it("says why it failed, and that consent ran out when it did", async () => {
    const { bank, call, ledger, host, time } = await connected();
    bank.failure = new Error("The bank didn't answer.");
    const failed = await call<Feed[]>("POST", ["feeds", "sync"], {});
    expect(failed.body.data[0]).toMatchObject({
      status: "failed",
      error: "The bank didn't answer.",
    });
    bank.failure = new ConsentExpired({ message: "N26 asks you to connect again." });
    await Effect.runPromise(ledger.provide(syncFeeds(ledger, host, APPLICATION, robin, time())));
    expect(ledger.run(ledger.feeds())[0]).toMatchObject({ status: "expired" });
    // An expired consent isn't tried again until it's given again.
    const asked = bank.asked.length;
    await Effect.runPromise(ledger.provide(syncFeeds(ledger, host, APPLICATION, robin, time())));
    expect(bank.asked).toHaveLength(asked);

    bank.failure = null;
    await call("POST", ["feeds"], { bank: { name: "N26", country: "DE" } });
    expect(ledger.run(ledger.feeds())).toMatchObject([{ status: "connected", error: null }]);
    expect(ledger.run(ledger.accounts())).toHaveLength(1);
  });

  it("disconnects: the bank's consent is ended and the lines stay", async () => {
    const { bank, call, ledger, entries } = await connected();
    const [feed] = ledger.run(ledger.feeds());
    const done = await call<Feed[]>("DELETE", ["feeds", feed!.id]);
    expect(done.body.data).toEqual([]);
    expect(bank.ended).toEqual(["session-1"]);
    expect(entries()).toHaveLength(1);
  });

  it("is refused to a viewer, and is no route of anything else", async () => {
    const { ledger, host } = setup();
    const request = {
      method: "POST",
      path: ["feeds", "sync"],
      query: new URLSearchParams(),
      body: {},
      actor: robin,
      role: "viewer" as const,
      workspace: { name: "Personal", kind: "personal" as const, currency: "EUR" },
      state: "s",
      now: START,
      application: APPLICATION,
    };
    expect(
      (await Effect.runPromise(ledger.provide(handleFeedRequest(ledger, host, request))))?.status,
    ).toBe(403);
    expect(
      await Effect.runPromise(
        ledger.provide(handleFeedRequest(ledger, host, { ...request, path: ["entries"] })),
      ),
    ).toBeNull();
  });

  it("needs an application only where the bank is asked, before it reads the request", async () => {
    const { call } = setup(false, false);
    expect((await call("GET", ["feeds"])).status).toBe(200);
    expect((await call("GET", ["banks"])).status).toBe(409);
    expect((await call("POST", ["feeds"], {})).status).toBe(400);
    expect((await call("POST", ["feeds", "complete"], {})).status).toBe(400);
    expect((await call("DELETE", ["feeds", "nope"])).status).toBe(404);
  });

  it.each([
    ["GET", ["feeds", "one"]],
    ["GET", ["banks", "one"]],
    ["POST", ["banks"]],
    ["POST", ["feeds", "other"]],
    ["PATCH", ["feeds", "sync"]],
    ["GET", ["feeds", "one", "more"]],
  ])("leaves %s %j to whoever answers next", async (method, path) => {
    const { call } = setup();
    expect(await call(method, path)).toBeNull();
  });
});

it("connects a bank account once when two consents finish together", async () => {
  const { ledger, call } = setup();
  const connect = () =>
    call<ConnectBankResponse>("POST", ["feeds"], { bank: { name: "N26", country: "DE" } });
  const answers = await Promise.all([connect(), connect()]);
  expect(answers.map((a) => a.status)).toEqual([201, 201]);
  expect(ledger.run(ledger.accounts())).toHaveLength(1);
  expect(ledger.run(ledger.feeds())).toHaveLength(1);
});

it("rolls back a failed feed and still imports the next account", async () => {
  const sql = memorySql();
  const { call, bank, entries, later, ledger } = setup(false, true, sql);
  bank.savingsToo = true;
  await call("POST", ["feeds"], { bank: { name: "N26", country: "DE" } });
  later(DAY);
  bank.booked = [line("2026-06-01", -100, "Coffee", "c1"), line("2026-06-01", -200, "Lunch", "c2")];
  ledger.run(sql`CREATE TRIGGER stop_main BEFORE INSERT ON ledger_lines
 WHEN NEW.amount_minor=-200 AND NEW.account_id=(SELECT id FROM ledger_accounts WHERE name='Main account')
 BEGIN SELECT RAISE(ABORT,'Import stopped'); END`);
  const result = await call<Feed[]>("POST", ["feeds", "sync"], {});
  expect(result.status).toBe(200);
  expect(result.body.data.map((f) => f.status)).toEqual(["failed", "connected"]);
  expect(entries().map((e) => e.accountId)).toEqual([
    result.body.data[1]!.accountId,
    result.body.data[1]!.accountId,
  ]);
});

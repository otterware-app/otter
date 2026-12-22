import * as Effect from "effect/Effect";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { ConsentExpired } from "@otter/ledger";

import { enableBanking, toMinor } from "./enable-banking.ts";

let pem: string;
let publicKey: CryptoKey;

const newPair = async () =>
  (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;

beforeAll(async () => {
  const pair = await newPair();
  publicKey = pair.publicKey;
  const der = new Uint8Array(
    (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer,
  );
  pem = `-----BEGIN PRIVATE KEY-----\n${Buffer.from(der).toString("base64")}\n-----END PRIVATE KEY-----`;
});

afterEach(() => vi.unstubAllGlobals());

type Call = { method: string; path: string; body: unknown; authorization: string };

/** Enable Banking, answering each path from `routes`. */
function api(routes: Record<string, (call: Call) => unknown>) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const { pathname, search } = new URL(url);
    const call: Call = {
      method: init.method ?? "GET",
      path: `${pathname}${search}`,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      authorization: new Headers(init.headers).get("authorization") ?? "",
    };
    calls.push(call);
    const route = Object.keys(routes).find((r) => `${call.method} ${call.path}`.startsWith(r));
    if (!route) return Response.json({ message: "Not found", error: "NOT_FOUND" }, { status: 404 });
    const answer = routes[route]!(call);
    return answer instanceof Response ? answer : Response.json(answer);
  });
  return calls;
}

const provider = () =>
  enableBanking({
    appId: "app-123",
    privateKey: pem,
    redirectUrl: "https://accounting.otterware.app/api/feeds/callback",
  });

const fromBase64Url = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

describe("Enable Banking", () => {
  it("signs each request as the application, for an hour", async () => {
    const calls = api({ "GET /aspsps": () => ({ aspsps: [] }) });
    await Effect.runPromise(provider().banks("BE"));
    const [header, payload, signature] = calls[0]!.authorization.replace("Bearer ", "").split(".");
    expect(JSON.parse(new TextDecoder().decode(fromBase64Url(header!)))).toEqual({
      typ: "JWT",
      alg: "RS256",
      kid: "app-123",
    });
    const claims = JSON.parse(new TextDecoder().decode(fromBase64Url(payload!)));
    expect(claims).toMatchObject({ iss: "enablebanking.com", aud: "api.enablebanking.com" });
    expect(claims.exp - claims.iat).toBe(3600);
    expect(
      await crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        publicKey,
        fromBase64Url(signature!),
        new TextEncoder().encode(`${header}.${payload}`),
      ),
    ).toBe(true);
  });

  it("lists a country's banks", async () => {
    const calls = api({
      "GET /aspsps": () => ({
        aspsps: [
          {
            name: "KBC",
            country: "BE",
            logo: "https://logos.example/kbc.png",
            maximum_consent_validity: 7776000,
          },
          { name: "Belfius", country: "BE", logo: "", maximum_consent_validity: 7776000 },
        ],
      }),
    });
    expect(await Effect.runPromise(provider().banks("BE"))).toEqual([
      { name: "KBC", country: "BE", logo: "https://logos.example/kbc.png" },
      { name: "Belfius", country: "BE", logo: null },
    ]);
    expect(calls[0]!.path).toBe("/aspsps?country=BE");
  });

  it("shares a bank list lookup, retries after a failure and keeps the successful list", async () => {
    let count = 0;
    const calls = api({
      "GET /aspsps": () =>
        ++count === 1
          ? Response.json({ message: "Try again" }, { status: 503 })
          : { aspsps: [{ name: "KBC" }] },
    });
    const lookup = provider().banks("BE");
    await expect(Effect.runPromise(lookup)).rejects.toThrow("Try again");
    const lists = await Effect.runPromise(Effect.all([lookup, lookup], { concurrency: 2 }));
    const saved = await Effect.runPromise(lookup);
    expect(saved).toEqual([{ name: "KBC", country: "BE", logo: null }]);
    expect(lists).toEqual([saved, saved]);
    expect(calls).toHaveLength(2);
  });

  it("asks for a consent no longer than the bank gives, on the business channel for a company", async () => {
    const calls = api({
      "GET /aspsps": () => ({
        aspsps: [{ name: "KBC", country: "BE", logo: "", maximum_consent_validity: 90 * 86400 }],
      }),
      "POST /auth": () => ({ url: "https://bank.example/consent", authorization_id: "a" }),
    });
    const started = await Effect.runPromise(
      provider().startConsent({
        bank: { name: "KBC", country: "BE" },
        state: "state-1",
        validUntil: new Date(Date.now() + 180 * 86_400_000),
        business: true,
      }),
    );
    expect(started).toEqual({ url: "https://bank.example/consent" });
    const sent = calls[1]!.body as { access: { valid_until: string }; [key: string]: unknown };
    expect(sent).toMatchObject({
      aspsp: { name: "KBC", country: "BE" },
      state: "state-1",
      redirect_url: "https://accounting.otterware.app/api/feeds/callback",
      psu_type: "business",
    });
    const days = (Date.parse(sent.access.valid_until) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(89);
    expect(days).toBeLessThanOrEqual(90);
  });

  it("makes a session from the bank's code, with the accounts that can be read", async () => {
    const calls = api({
      "POST /sessions": () => ({
        session_id: "session-9",
        access: { valid_until: "2027-03-01T00:00:00.000000+00:00" },
        accounts: [
          {
            uid: "uid-1",
            identification_hash: "hash-1",
            account_id: { iban: "BE68539007547034" },
            name: "Zichtrekening",
            currency: "EUR",
            cash_account_type: "CACC",
          },
          { identification_hash: "hash-2", currency: "EUR", cash_account_type: "SVGS" },
        ],
      }),
    });
    expect(await Effect.runPromise(provider().finishConsent("the-code"))).toEqual({
      session: "session-9",
      validUntil: Date.parse("2027-03-01T00:00:00Z"),
      accounts: [
        {
          uid: "uid-1",
          hash: "hash-1",
          iban: "BE68539007547034",
          name: "Zichtrekening",
          currency: "EUR",
          kind: "bank",
        },
      ],
    });
    expect(calls[0]!.body).toEqual({ code: "the-code" });
  });

  it("reads every page of an account's lines, booked ones as lines and the rest apart", async () => {
    const calls = api({
      "GET /accounts/uid-1/transactions": ({ path }) =>
        path.includes("continuation_key=page-2")
          ? {
              transactions: [
                {
                  transaction_amount: { currency: "EUR", amount: "3200.00" },
                  credit_debit_indicator: "CRDT",
                  status: "BOOK",
                  booking_date: "2026-11-25",
                  debtor: { name: "Acme NV" },
                  debtor_account: { iban: "BE71096123456769" },
                  remittance_information: ["SALARY", "NOVEMBER"],
                  reference_number: "RF18539007547034",
                  entry_reference: "ref-2",
                },
              ],
            }
          : {
              continuation_key: "page-2",
              transactions: [
                { status: "RJCT" },
                {
                  transaction_amount: { currency: "EUR", amount: "42.1" },
                  credit_debit_indicator: "DBIT",
                  status: "BOOK",
                  booking_date: "2026-12-01",
                  value_date: "2026-12-02",
                  creditor: { name: "  Delhaize   Ixelles " },
                  bank_transaction_code: { description: "Card payment" },
                  exchange_rate: {
                    exchange_rate: "1.08",
                    instructed_amount: { currency: "USD", amount: "45.47" },
                  },
                  entry_reference: "ref-1",
                },
                {
                  transaction_amount: { currency: "EUR", amount: "9.90" },
                  credit_debit_indicator: "DBIT",
                  status: "PDNG",
                  remittance_information: ["Card hold"],
                },
                {
                  transaction_amount: { currency: "EUR", amount: "5.00" },
                  credit_debit_indicator: "DBIT",
                  status: "RJCT",
                  booking_date: "2026-12-01",
                },
              ],
            },
    });
    const lines = await Effect.runPromise(
      provider().lines({
        session: "session-9",
        account: "uid-1",
        from: "2025-12-07",
        first: true,
        digits: 2,
      }),
    );
    expect(calls.map((c) => c.path)).toEqual([
      "/accounts/uid-1/transactions?date_from=2025-12-07&strategy=longest",
      "/accounts/uid-1/transactions?date_from=2025-12-07&strategy=longest&continuation_key=page-2",
    ]);
    expect(lines.booked).toMatchObject([
      {
        bookedOn: "2026-12-01",
        valueOn: "2026-12-02",
        amountMinor: -42_10,
        description: "Card payment",
        counterparty: "Delhaize Ixelles",
        externalId: "ref-1",
        raw: { "Original amount": "45.47 USD", "Exchange rate": "1.08", Amount: "-42.1 EUR" },
      },
      {
        bookedOn: "2026-11-25",
        amountMinor: 3200_00,
        description: "SALARY NOVEMBER",
        counterparty: "Acme NV",
        counterpartyAccount: "BE71096123456769",
        reference: "RF18539007547034",
        externalId: "ref-2",
      },
    ]);
    expect(lines.pending).toEqual([
      { bookedOn: null, amountMinor: -9_90, currency: "EUR", description: "Card hold" },
    ]);
  });

  it("tells an ended consent and a bank's daily limit from other failures", async () => {
    const failing = (error: string, status = 400) =>
      api({
        "GET /accounts": () => Response.json({ message: "No", code: status, error }, { status }),
      });
    const read = () =>
      Effect.runPromise(
        provider().lines({
          session: "s",
          account: "uid-1",
          from: "2026-01-01",
          first: false,
          digits: 2,
        }),
      );
    failing("EXPIRED_SESSION", 401);
    await expect(read()).rejects.toBeInstanceOf(ConsentExpired);
    failing("ASPSP_RATE_LIMIT_EXCEEDED", 429);
    await expect(read()).rejects.toThrow("only a few syncs a day");
    failing("ASPSP_ERROR", 400);
    await expect(read()).rejects.toThrow("The bank connection failed: No");
  });

  it("ends the consent at the bank", async () => {
    const calls = api({ "DELETE /sessions/session-9": () => ({ message: "OK" }) });
    await Effect.runPromise(provider().endConsent("session-9"));
    expect(calls[0]).toMatchObject({ method: "DELETE", path: "/sessions/session-9" });
  });

  it("reads an OpenSSL key as well as the control panel's", async () => {
    const pair = await newPair();
    const { createPrivateKey } = await import("node:crypto");
    const pkcs1 = createPrivateKey({
      key: Buffer.from((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer),
      format: "der",
      type: "pkcs8",
    }).export({ type: "pkcs1", format: "pem" }) as string;
    expect(pkcs1).toContain("BEGIN RSA PRIVATE KEY");
    const calls = api({ "GET /aspsps": () => ({ aspsps: [] }) });
    await Effect.runPromise(
      enableBanking({ appId: "a", privateKey: pkcs1, redirectUrl: "https://x.example" }).banks(
        "BE",
      ),
    );
    const [header, payload, signature] = calls[0]!.authorization.replace("Bearer ", "").split(".");
    expect(
      await crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        pair.publicKey,
        fromBase64Url(signature!),
        new TextEncoder().encode(`${header}.${payload}`),
      ),
    ).toBe(true);
  });
});

describe("an amount from the bank", () => {
  it("becomes minor units without rounding through a fraction", () => {
    expect(toMinor("1.23", 2)).toBe(123);
    expect(toMinor("-12.5", 2)).toBe(-1250);
    expect(toMinor("1050", 0)).toBe(1050);
    expect(toMinor("0.1", 3)).toBe(100);
    expect(toMinor("19.99", 2)).toBe(1999);
    expect(() => toMinor("1,23", 2)).toThrow("isn't a number");
  });
});

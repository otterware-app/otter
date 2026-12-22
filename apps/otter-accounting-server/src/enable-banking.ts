import type * as Result from "effect/Result";
import * as G from "effect/SchemaGetter";
import * as Option from "effect/Option";
/**
 * Enable Banking (https://enablebanking.com/docs/api/reference/): the licensed provider the bank
 * connections go through. The server is its application: each request carries a JWT signed with
 * the application's private key. A user consents at their own bank, which sends them back with a
 * code; the session made from it reads that user's accounts until the consent ends. Read only:
 * this asks for balances and transactions, never payments.
 */

import * as Effect from "effect/Effect";
import * as Cache from "effect/Cache";
import * as Duration from "effect/Duration";
import * as Exit from "effect/Exit";
import { attempt, evaluate } from "@otter/shared/effects";
import * as S from "effect/Schema";
import type { ImportLine, PendingLine } from "@otter/contracts/accounting";
import { ConsentExpired, type BankProvider, type RemoteAccount } from "@otter/ledger";

const API = "https://api.enablebanking.com";
const TOKEN_SECONDS = 3600;
const MAX_PAGES = 200;

export type EnableBankingConfig = {
  appId: string;
  /** PEM, as Enable Banking's control panel gives it (PKCS#8) or OpenSSL writes it (PKCS#1). */
  privateKey: string;
  /** Where the bank sends the user back: registered with the application. */
  redirectUrl: string;
};

const text = S.optional(S.NullOr(S.String)).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
const amount = S.Struct({ currency: S.String, amount: S.String });
const party = S.optional(S.NullOr(S.Struct({ name: text }))).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
const accountId = S.optional(S.NullOr(S.Struct({ iban: text }))).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
const transaction = S.Struct({
  entry_reference: text,
  transaction_amount: amount,
  creditor: party,
  creditor_account: accountId,
  debtor: party,
  debtor_account: accountId,
  bank_transaction_code: S.optional(S.NullOr(S.Struct({ description: text }))).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
  credit_debit_indicator: S.Literals(["CRDT", "DBIT"]),
  status: text,
  booking_date: text,
  value_date: text,
  transaction_date: text,
  reference_number: text,
  remittance_information: S.optional(S.NullOr(S.mutable(S.Array(S.String)))).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
  exchange_rate: S.optional(
    S.NullOr(
      S.Struct({
        exchange_rate: text,
        instructed_amount: S.optional(S.NullOr(amount)).pipe(
          S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
        ),
      }),
    ),
  ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
  merchant_category_code: text,
  note: text,
});
type Transaction = typeof transaction.Type;
const undated = S.Struct({
  status: text.check(S.makeFilter((status) => status !== "PDNG" && status !== "HOLD")),
  booking_date: S.optional(S.Null),
  value_date: S.optional(S.Null),
  transaction_date: S.optional(S.Null),
});
const transactions = S.Struct({
  transactions: S.mutable(
    S.Array(
      S.Union([
        transaction,
        undated.pipe(
          S.decodeTo(S.Null, { decode: G.transform(() => null), encode: G.transform(() => ({})) }),
        ),
      ]),
    ),
  ),
  continuation_key: text,
});
const banks = S.Struct({
  aspsps: S.mutable(
    S.Array(
      S.Struct({
        name: S.String,
        logo: text,
        maximum_consent_validity: S.optional(S.NullOr(S.Finite)).pipe(
          S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
        ),
      }),
    ),
  ),
});
const sessionAnswer = S.Struct({
  session_id: S.String,
  access: S.Struct({ valid_until: S.String }),
  accounts: S.mutable(
    S.Array(
      S.Union([
        S.Struct({
          uid: S.String.check(S.isMinLength(1)),
          identification_hash: S.String,
          account_id: accountId,
          name: text,
          product: text,
          currency: S.String,
          cash_account_type: text,
        }),
        S.Struct({ uid: S.optional(S.NullOr(S.Literal(""))) }),
      ]),
    ),
  ),
});
const refusal = S.Struct({ message: text, error: text });

const readRefusal = S.decodeUnknownOption(refusal);
const readTransactions = S.decodeUnknownResult(transactions);
const readBanks = S.decodeUnknownResult(banks);
const readSession = S.decodeUnknownResult(sessionAnswer);
const readUrl = S.decodeUnknownResult(S.Struct({ url: S.String }));
const readEmpty = S.decodeUnknownResult(S.Unknown);
const KINDS: Record<string, RemoteAccount["kind"]> = {
  CACC: "bank",
  CARD: "card",
  CASH: "bank",
  LOAN: "bank",
  OTHR: "bank",
  SVGS: "savings",
};

/** The consent is over, whatever the reason: the user gives it again. */
const ENDED = new Set([
  "EXPIRED_SESSION",
  "CLOSED_SESSION",
  "REVOKED_SESSION",
  "SESSION_DOES_NOT_EXIST",
  "ACCOUNT_DOES_NOT_EXIST",
]);

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

function derLength(length: number): number[] {
  if (length < 128) return [length];
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest >>= 8) bytes.unshift(rest & 255);
  return [128 | bytes.length, ...bytes];
}

/** PKCS#1 ("RSA PRIVATE KEY") inside the PKCS#8 wrapper WebCrypto reads. */
function pkcs8(pkcs1: Uint8Array): Uint8Array {
  const rsa = [
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
  ];
  const key = [0x04, ...derLength(pkcs1.length), ...pkcs1];
  const body = [0x02, 0x01, 0x00, ...rsa, ...key];
  return new Uint8Array([0x30, ...derLength(body.length), ...body]);
}

const signingKey = (pem: string) =>
  attempt(() => {
    const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\s/g, "")), (c) =>
      c.charCodeAt(0),
    );
    return crypto.subtle.importKey(
      "pkcs8",
      pem.includes("BEGIN RSA PRIVATE KEY") ? pkcs8(der) : der,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
  });

/** A decimal as the API writes it ("-12.5") in minor units, without passing through a float. */
export function toMinor(amount: string, digits: number): number {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(amount.trim());
  if (!match) throw new Error(`The bank sent an amount that isn't a number: ${amount}`);
  const fraction = (match[3] ?? "").padEnd(digits, "0").slice(0, digits);
  const minor = Number(`${match[2]}${fraction}`);
  return match[1] ? -minor : minor;
}

const words = (value: string | null | undefined, max: number) =>
  value?.replace(/\s+/g, " ").trim().slice(0, max) || null;

/** What the line is, in the bank's words: what was written with it, else its kind, else who. */
const describe = (t: Transaction) =>
  words(t.remittance_information?.join(" "), 1000) ??
  words(t.bank_transaction_code?.description, 1000) ??
  words((t.credit_debit_indicator === "DBIT" ? t.creditor : t.debtor)?.name, 200) ??
  "No description";

function toLine(t: Transaction, digits: number): ImportLine | null {
  const bookedOn = t.booking_date ?? t.value_date ?? t.transaction_date;
  if (!bookedOn) return null;
  const out = t.credit_debit_indicator === "DBIT";
  const amount = Math.abs(toMinor(t.transaction_amount.amount, digits));
  const other = out ? t.creditor : t.debtor;
  const account = out ? t.creditor_account : t.debtor_account;
  const said = words(t.remittance_information?.join(" "), 1000);
  const counterparty = words(other?.name, 200);
  const original = t.exchange_rate?.instructed_amount;
  const raw = Object.entries({
    "Entry reference": t.entry_reference,
    "Booking date": t.booking_date,
    "Value date": t.value_date,
    "Transaction date": t.transaction_date,
    Amount: `${out ? "-" : ""}${t.transaction_amount.amount} ${t.transaction_amount.currency}`,
    "Original amount": original ? `${original.amount} ${original.currency}` : null,
    "Exchange rate": t.exchange_rate?.exchange_rate,
    Remittance: said,
    "Bank's code": t.bank_transaction_code?.description,
    "Merchant category": t.merchant_category_code,
    Note: t.note,
  }).flatMap(([key, value]) => (value ? [[key, value.slice(0, 2000)] as const] : []));
  return {
    bookedOn,
    valueOn: t.value_date ?? null,
    amountMinor: out ? -amount : amount,
    description: describe(t),
    counterparty,
    counterpartyAccount: words(account?.iban, 64),
    reference: words(t.reference_number, 200),
    // The one id the API says stays the same for an account, whenever its lines are read.
    externalId: words(t.entry_reference, 200),
    raw: Object.fromEntries(raw),
  };
}

export function enableBanking(config: EnableBankingConfig): BankProvider {
  const key = Effect.runSync(Effect.cached(signingKey(config.privateKey)));
  let token: { value: string; until: number } | null = null;

  const bearer = Effect.fnUntraced(function* () {
    const now = Math.floor(Date.now() / 1000);
    if (token && token.until > now + 60) return token.value;
    const part = (value: object) => base64url(new TextEncoder().encode(JSON.stringify(value)));
    const signed = `${part({ typ: "JWT", alg: "RS256", kid: config.appId })}.${part({
      iss: "enablebanking.com",
      aud: "api.enablebanking.com",
      iat: now,
      exp: now + TOKEN_SECONDS,
    })}`;
    const signer = yield* key;
    const signature = yield* attempt(() =>
      crypto.subtle.sign("RSASSA-PKCS1-v1_5", signer, new TextEncoder().encode(signed)),
    );
    token = {
      value: `${signed}.${base64url(new Uint8Array(signature))}`,
      until: now + TOKEN_SECONDS,
    };
    return token.value;
  });

  const unavailable = () =>
    new Error("The bank connection service couldn't be reached. It'll be tried again.");
  const request = Effect.fnUntraced(function* <A>(
    decode: (input: unknown) => Result.Result<A, S.SchemaError>,
    method: string,
    path: string,
    body?: unknown,
  ): Effect.fn.Return<A, Error | ConsentExpired> {
    const authorization = `Bearer ${yield* bearer()}`;
    return yield* Effect.gen(function* () {
      const response = yield* attempt((signal) =>
        fetch(`${API}${path}`, {
          method,
          headers: {
            authorization,
            accept: "application/json",
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal,
        }),
      ).pipe(Effect.mapError(unavailable));
      const read = attempt(() => response.json());
      if (response.ok) {
        const raw = yield* read;
        const parsed = decode(raw);
        if (parsed._tag === "Failure")
          return yield* Effect.fail(
            new Error("The bank connection failed. Try again.", { cause: parsed.failure }),
          );
        return parsed.success;
      }
      const failure = Option.getOrUndefined(
        readRefusal(yield* read.pipe(Effect.catch(() => Effect.succeed(null)))),
      );
      if (failure?.error && ENDED.has(failure.error))
        return yield* new ConsentExpired({
          message: "Your bank's permission has ended. Connect it again.",
        });
      if (failure?.error === "ASPSP_RATE_LIMIT_EXCEEDED")
        return yield* Effect.fail(
          new Error("Your bank allows only a few syncs a day. It'll be tried again later."),
        );
      return yield* Effect.fail(
        new Error(
          failure?.message
            ? `The bank connection failed: ${failure.message}`
            : `The bank connection failed (${response.status}).`,
        ),
      );
    }).pipe(Effect.timeoutOrElse({ duration: 30_000, orElse: () => Effect.fail(unavailable()) }));
  });

  const aspsps = Effect.runSync(
    Cache.makeWith(
      (country: string) =>
        request(readBanks, "GET", `/aspsps?country=${country}`).pipe(Effect.map((r) => r.aspsps)),
      {
        capacity: 26 * 26,
        timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
      },
    ),
  );

  return {
    banks: Effect.fnUntraced(function* (country: string) {
      return (yield* Cache.get(aspsps, country)).map(({ name, logo }) => ({
        name,
        country,
        logo: logo || null,
      }));
    }),

    startConsent: Effect.fnUntraced(function* ({
      bank,
      state,
      validUntil,
      business,
    }: Parameters<BankProvider["startConsent"]>[0]) {
      const longest = (yield* Cache.get(aspsps, bank.country)).find(
        (a) => a.name === bank.name,
      )?.maximum_consent_validity;
      // A bank refuses a consent asked for longer than it gives.
      const until = longest
        ? Math.min(validUntil.getTime(), Date.now() + longest * 1000)
        : validUntil.getTime();
      const { url } = yield* request(readUrl, "POST", "/auth", {
        access: { valid_until: new Date(until - 60_000).toISOString() },
        aspsp: bank,
        state,
        redirect_url: config.redirectUrl,
        psu_type: business ? "business" : "personal",
      });
      return { url };
    }),

    finishConsent: Effect.fnUntraced(function* (code: string) {
      const session = yield* request(readSession, "POST", "/sessions", { code });
      return {
        session: session.session_id,
        validUntil: Date.parse(session.access.valid_until),
        accounts: session.accounts.flatMap((a) =>
          "identification_hash" in a
            ? [
                {
                  uid: a.uid,
                  hash: a.identification_hash,
                  iban: a.account_id?.iban ?? null,
                  name: words(a.name ?? a.product, 120),
                  currency: a.currency,
                  kind: KINDS[a.cash_account_type ?? ""] ?? "bank",
                },
              ]
            : [],
        ),
      };
    }),

    lines: Effect.fnUntraced(function* ({
      account,
      from,
      first,
      digits,
    }: Parameters<BankProvider["lines"]>[0]) {
      const booked: ImportLine[] = [];
      const pending: PendingLine[] = [];
      let next: string | null = null;
      for (let page = 0; page < MAX_PAGES; page++) {
        const query = new URLSearchParams({ date_from: from });
        // The first time, as far back as the bank gives.
        if (first) query.set("strategy", "longest");
        if (next) query.set("continuation_key", next);
        const answer: typeof transactions.Type = yield* request(
          readTransactions,
          "GET",
          `/accounts/${encodeURIComponent(account)}/transactions?${query}`,
        );
        yield* evaluate(() => {
          for (const t of answer.transactions) {
            if (!t) continue;
            const line = toLine(t, digits);
            if (t.status === "BOOK" && line) booked.push(line);
            else if (t.status === "PDNG" || t.status === "HOLD")
              pending.push({
                bookedOn: line?.bookedOn ?? null,
                amountMinor:
                  (t.credit_debit_indicator === "DBIT" ? -1 : 1) *
                  Math.abs(toMinor(t.transaction_amount.amount, digits)),
                currency: t.transaction_amount.currency,
                description: describe(t),
              });
          }
        });
        next = answer.continuation_key ?? null;
        if (!next) break;
      }
      return { booked, pending };
    }),

    endConsent: Effect.fnUntraced(function* (session: string) {
      yield* request(readEmpty, "DELETE", `/sessions/${encodeURIComponent(session)}`);
    }),
  };
}

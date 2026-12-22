import { transaction } from "./sql.ts";
import type { SqlClient } from "effect/sql/SqlClient";
import { isSqlError, type SqlError } from "effect/sql/SqlError";
import * as Data from "effect/Data";
import { evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import {
  connectBankSchema,
  setBankApplicationSchema,
  type AccountKind,
  type Bank,
  type ConnectBank,
  type ConnectBankResponse,
  type Feed,
  type ImportLine,
  type PendingLine,
} from "@otter/contracts/accounting";
import * as S from "effect/Schema";

import type { LedgerRequest, LedgerResponse } from "./api.ts";
import { minorDigits } from "./csv.ts";
import type { Ledger } from "./ledger.ts";
import { requestBody } from "./validation.ts";
import { LedgerError } from "./store.ts";

export type RemoteAccount = {
  uid: string;
  hash: string;
  iban: string | null;
  name: string | null;
  currency: string;
  kind: AccountKind;
};

export type StoredBankApplication = { appId: string; sealedKey: string; owner: string };

export interface BankHost {
  redirectUrl: string;
  seal(owner: string, privateKey: string): Effect.Effect<string, Error>;
  provider(application: StoredBankApplication): Effect.Effect<BankProvider, Error>;
}

const readApplication = requestBody(setBankApplicationSchema);
export const acceptBankApplication = Effect.fnUntraced(function* (
  host: BankHost,
  owner: string,
  input: unknown,
): Effect.fn.Return<StoredBankApplication, Error | LedgerError> {
  const { appId, privateKey } = yield* evaluate(() => readApplication(input));
  const application = { appId, sealedKey: yield* host.seal(owner, privateKey), owner };
  const provider = yield* host.provider(application);
  yield* provider
    .banks("BE")
    .pipe(
      Effect.mapError(
        (failure) =>
          new LedgerError(
            400,
            "invalid",
            `Enable Banking didn't accept that application. ${failure.message}`.trim(),
          ),
      ),
    );
  return application;
});

export const endFeeds = Effect.fnUntraced(function* (
  ledger: Ledger,
  host: BankHost,
  application: StoredBankApplication,
) {
  const provider = yield* host.provider(application);
  for (const feed of yield* ledger.feeds()) {
    const session = (yield* ledger.feedAccess(feed.id))!.session;
    yield* Effect.ignore(provider.endConsent(session));
    yield* ledger.removeFeed(feed.id);
  }
});

export class ConsentExpired extends Data.TaggedError("ConsentExpired")<{ message: string }> {}

export interface BankProvider {
  banks(country: string): Effect.Effect<Bank[], Error>;
  startConsent(input: {
    bank: Feed["bank"];
    state: string;
    validUntil: Date;
    business: boolean;
  }): Effect.Effect<{ url: string } | { code: string }, Error>;
  finishConsent(
    code: string,
  ): Effect.Effect<{ session: string; validUntil: number; accounts: RemoteAccount[] }, Error>;
  lines(input: {
    session: string;
    account: string;
    from: string;
    first: boolean;
    digits: number;
  }): Effect.Effect<{ booked: ImportLine[]; pending: PendingLine[] }, Error | ConsentExpired>;
  endConsent(session: string): Effect.Effect<void, Error>;
}

const DAY = 86_400_000;
const CONSENT_MS = 180 * DAY;
const FIRST_HISTORY_MS = 365 * DAY;
const OVERLAP_MS = 7 * DAY;
const MAX_LINES = 20_000;

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const storageFailure = (error: unknown) =>
  Effect.as(
    Effect.logError(isSqlError(error) ? error.reason.cause : error),
    new Error("The bank connection failed. Try again."),
  );

export const syncFeed = Effect.fnUntraced(function* (
  ledger: Ledger,
  provider: BankProvider,
  actor: LedgerRequest["actor"],
  id: string,
  now: number,
): Effect.fn.Return<void, Error | LedgerError | SqlError, SqlClient> {
  const feed = yield* ledger.feedAccess(id);
  if (!feed) return yield* new LedgerError(404, "not_found", "The connection isn't there.");
  const first = feed.lastSyncedAt === null;
  const from = yield* evaluate(() =>
    day(first ? now - FIRST_HISTORY_MS : Date.parse(feed.lastSyncedAt!) - OVERLAP_MS),
  );
  const recordFailure = (error: Error, expired: boolean) =>
    ledger.feedSynced(id, { at: now, error: error.message, expired });
  yield* provider
    .lines({
      session: feed.session,
      account: feed.remote,
      from,
      first,
      digits: minorDigits(feed.currency),
    })
    .pipe(
      Effect.flatMap(
        ({ booked, pending }): Effect.Effect<void, Error | LedgerError | SqlError, SqlClient> =>
          transaction(
            Effect.gen(function* () {
              for (let at = 0; at < booked.length; at += MAX_LINES)
                yield* ledger.importLines(actor, {
                  accountId: feed.accountId,
                  name: feed.bank.name,
                  format: "feed",
                  lines: booked.slice(at, at + MAX_LINES).map((line) => ({
                    valueOn: null,
                    counterparty: null,
                    counterpartyAccount: null,
                    reference: null,
                    externalId: null,
                    raw: null,
                    ...line,
                  })),
                  key: `feed-${id}-${now}-${at}`,
                });
              yield* ledger.feedSynced(id, {
                at: now,
                pending,
                historyFrom: booked.reduce<string | null>(
                  (min, line) => (min === null || line.bookedOn < min ? line.bookedOn : min),
                  null,
                ),
              });
            }),
          ),
      ),
      Effect.catchDefect((error) => Effect.flatMap(storageFailure(error), Effect.fail)),
      Effect.catchTags(
        {
          ConsentExpired: (error) => recordFailure(error, true),
          LedgerError: (error: LedgerError) => Effect.fail(error),
        },
        (error) =>
          isSqlError(error)
            ? Effect.flatMap(storageFailure(error), (failure) => recordFailure(failure, false))
            : recordFailure(error, false),
      ),
    );
});

export const syncFeeds = Effect.fnUntraced(function* (
  ledger: Ledger,
  host: BankHost,
  application: StoredBankApplication | null,
  actor: LedgerRequest["actor"],
  now: number,
): Effect.fn.Return<void, Error | LedgerError | SqlError, SqlClient> {
  if (!application) return;
  const provider = yield* host.provider(application);
  for (const feed of yield* ledger.feeds())
    if (feed.status !== "expired") yield* syncFeed(ledger, provider, actor, feed.id, now);
});

export const completeConsent = Effect.fnUntraced(function* (
  ledger: Ledger,
  provider: BankProvider,
  actor: LedgerRequest["actor"],
  code: string,
  { bank, accountId }: ConnectBank,
  now: number,
): Effect.fn.Return<Feed[], Error | LedgerError | SqlError, SqlClient> {
  const consent = yield* provider.finishConsent(code);
  const feeds = yield* transaction(
    Effect.gen(function* () {
      const accounts = yield* ledger.accounts();
      const theirs = [];
      for (const remote of consent.accounts) {
        const id =
          (consent.accounts.length === 1 ? accountId : undefined) ??
          (remote.iban ? yield* ledger.accountByNumber(remote.iban) : null);
        const held = accounts.find((a) => a.id === id);
        if (held && held.currency !== remote.currency)
          return yield* new LedgerError(
            400,
            "invalid",
            `${held.name} is in ${held.currency}, and the bank's account is in ${remote.currency}.`,
          );
        theirs.push(id);
      }
      // Every account and feed is made before the first sync waits on the bank: another consent
      // completing meanwhile finds them, and makes none of them twice.
      const saved = [];
      for (const [i, remote] of consent.accounts.entries())
        saved.push(
          yield* ledger.saveFeed({
            accountId:
              theirs[i] ??
              (yield* ledger.createAccount(actor, {
                name: remote.name ?? bank.name,
                kind: remote.kind,
                currency: remote.currency,
                institution: bank.name,
                number: remote.iban,
                openingMinor: 0,
              })).data.id,
            bank,
            session: consent.session,
            remote: remote.uid,
            remoteHash: remote.hash,
            validUntil: consent.validUntil,
          }),
        );
      return saved;
    }),
  );
  for (const feed of feeds) yield* syncFeed(ledger, provider, actor, feed.id, now);
  return yield* ledger.feeds();
});

export type FeedRequest = LedgerRequest & {
  state: string;
  now: number;
  application: StoredBankApplication | null;
};

export const completeConsentSchema = S.Struct({
  ...connectBankSchema.fields,
  code: S.String.check(S.isMinLength(1)).check(S.isMaxLength(2000)),
});

const ok = (data: unknown, status = 200): LedgerResponse => ({ status, body: { data } });

const fail = (status: number, code: string, message: string): LedgerResponse => ({
  status,
  body: { error: { code, message } },
});

function feedFailure(error: unknown): LedgerResponse {
  return fail(
    502,
    "bank",
    error instanceof Error ? error.message : "The bank connection failed. Try again.",
  );
}

type FeedCall = { ledger: Ledger; host: BankHost; request: FeedRequest };

const ownersProvider = Effect.fnUntraced(function* ({
  host,
  request,
}: FeedCall): Effect.fn.Return<BankProvider, Error | LedgerError> {
  if (!request.application)
    return yield* new LedgerError(
      409,
      "no_bank_application",
      request.role === "owner"
        ? "Add your Enable Banking application first."
        : "This workspace's owner hasn't added their Enable Banking application yet.",
    );
  return yield* host.provider(request.application);
});

const countrySchema = S.String.check(S.isPattern(/^[A-Z]{2}$/)).pipe(
  S.withDecodingDefault(Effect.succeed("BE")),
);

const readCountry = S.decodeUnknownEffect(countrySchema);
const readConnect = S.decodeUnknownEffect(connectBankSchema);
const readConsent = S.decodeUnknownEffect(completeConsentSchema);
const readSync = S.decodeUnknownEffect(
  S.Struct({ id: S.optional(S.String.check(S.isMaxLength(64))) }),
);
const listBanks = Effect.fnUntraced(function* (call: FeedCall) {
  const provider = yield* ownersProvider(call);
  const country = call.request.query.get("country") ?? undefined;
  return ok(yield* provider.banks(yield* readCountry(country)));
});

const startConnection = Effect.fnUntraced(function* (call: FeedCall) {
  const { ledger, request } = call;
  const input = yield* readConnect(request.body);
  const provider = yield* ownersProvider(call);
  const started = yield* provider.startConsent({
    bank: input.bank,
    state: request.state,
    validUntil: new Date(request.now + CONSENT_MS),
    business: request.workspace.kind === "holding",
  });
  const answer: ConnectBankResponse =
    "url" in started
      ? { url: started.url, feeds: [] }
      : {
          url: null,
          feeds: yield* completeConsent(
            ledger,
            provider,
            request.actor,
            started.code,
            input,
            request.now,
          ),
        };
  return ok(answer, 201);
});

const completeConnection = Effect.fnUntraced(function* (call: FeedCall) {
  const { ledger, request } = call;
  const { code, ...input } = yield* readConsent(request.body);
  const provider = yield* ownersProvider(call);
  return ok(yield* completeConsent(ledger, provider, request.actor, code, input, request.now), 201);
});

const syncConnections = Effect.fnUntraced(function* (call: FeedCall) {
  const { ledger, host, request } = call;
  const { actor, application, now } = request;
  const { id: only } = yield* readSync(request.body ?? {});
  if (only) yield* syncFeed(ledger, yield* ownersProvider(call), actor, only, now);
  else yield* syncFeeds(ledger, host, application, actor, now);
  return ok(yield* ledger.feeds());
});

const disconnect = Effect.fnUntraced(function* (call: FeedCall, id: string) {
  const { ledger } = call;
  const { feed, consentStillFeeds } = yield* transaction(
    Effect.gen(function* () {
      const feed = yield* ledger.feedAccess(id);
      if (!feed) return yield* new LedgerError(404, "not_found", "The connection isn't there.");
      yield* ledger.removeFeed(feed.id);
      for (const other of yield* ledger.feeds())
        if ((yield* ledger.feedAccess(other.id))?.session === feed.session)
          return { feed, consentStillFeeds: true };
      return { feed, consentStillFeeds: false };
    }),
  );
  if (!consentStillFeeds)
    yield* ownersProvider(call).pipe(
      Effect.flatMap((provider) => provider.endConsent(feed.session)),
      Effect.ignore,
    );
  return ok(yield* ledger.feeds());
});

const feedRoutes: Record<
  string,
  (
    call: FeedCall,
    id: string,
  ) => Effect.Effect<LedgerResponse, Error | LedgerError | S.SchemaError | SqlError, SqlClient>
> = {
  "GET banks": listBanks,
  "GET feeds": ({ ledger }) => Effect.map(ledger.feeds(), ok),
  "POST feeds": startConnection,
  "POST feeds/complete": completeConnection,
  "POST feeds/sync": syncConnections,
  "DELETE feeds/:id": disconnect,
};

/**
 * The connection routes of a workspace, or null for any other. `POST feeds/complete` is the
 * server's own, for when the bank sends the user back: it must never be reachable from outside.
 */
export const handleFeedRequest = Effect.fnUntraced(function* (
  ledger: Ledger,
  host: BankHost,
  request: FeedRequest,
) {
  const { method } = request;
  const [resource, id, ...rest] = request.path;
  if ((resource !== "feeds" && resource !== "banks") || rest.length) return null;
  if (method !== "GET" && request.role === "viewer")
    return fail(403, "forbidden", "You can view this workspace, not change it.");
  yield* ledger.seed(request.workspace.kind);

  const collection = `${method} ${resource}`;
  const answer = id
    ? (feedRoutes[`${collection}/${id}`] ?? feedRoutes[`${collection}/:id`])
    : feedRoutes[collection];
  if (!answer) return null;
  return yield* answer({ ledger, host, request }, id ?? "").pipe(
    Effect.catchTag("SchemaError", () => Effect.succeed(fail(400, "invalid", "Invalid request."))),
    Effect.catchTag("LedgerError", (error) =>
      Effect.succeed(fail(error.status, error.code, error.message)),
    ),
    Effect.catchDefect((error) => Effect.map(storageFailure(error), feedFailure)),
    Effect.catch((error) =>
      isSqlError(error)
        ? Effect.map(storageFailure(error), feedFailure)
        : Effect.succeed(feedFailure(error)),
    ),
  );
});

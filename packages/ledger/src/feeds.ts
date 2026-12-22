/**
 * Bank connections over a ledger: the consent given at the bank, the lines it brings, and how a
 * sync went. The provider is whoever reaches the banks (Enable Banking, on the server; a made-up
 * one in development), as the application of the Otter account that owns the workspace: they
 * bring it, and nobody else's is used. A feed only reads, and what it brings goes in as a statement's lines do:
 * each known by the bank's own id, so a sync that overlaps the last adds nothing twice.
 */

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
import { z } from "zod";

import type { LedgerRequest, LedgerResponse } from "./api.ts";
import { minorDigits } from "./csv.ts";
import type { Ledger } from "./ledger.ts";
import { LedgerError } from "./store.ts";

export type RemoteAccount = {
  /** The provider's name for the account within this consent. */
  uid: string;
  /** The same account under any consent: what tells a reconnection from a new account. */
  hash: string;
  iban: string | null;
  name: string | null;
  currency: string;
  kind: AccountKind;
};

/**
 * An Otter account's own application with the provider: its id, its private key as the host
 * sealed it, and whose it is. The workspaces that account owns are reached through it.
 */
export type StoredBankApplication = { appId: string; sealedKey: string; owner: string };

/**
 * What serves the ledger gives bank connections: how a key is kept so it can't be read where
 * it's stored, and the provider as an account's own application.
 */
export interface BankHost {
  /** Where a bank sends the user back: what the owner registers with their application. */
  redirectUrl: string;
  seal(owner: string, privateKey: string): Promise<string>;
  provider(application: StoredBankApplication): Promise<BankProvider>;
}

/**
 * An application someone brings, sealed and ready to keep. It is asked something only its key
 * can answer first: one Enable Banking doesn't accept isn't kept.
 */
export async function acceptBankApplication(
  host: BankHost,
  owner: string,
  input: unknown,
): Promise<StoredBankApplication> {
  const { appId, privateKey } = setBankApplicationSchema.parse(input);
  const application = { appId, sealedKey: await host.seal(owner, privateKey), owner };
  await (await host.provider(application)).banks("BE").catch((failure: unknown) => {
    throw new LedgerError(
      400,
      "invalid",
      `Enable Banking didn't accept that application. ${failure instanceof Error ? failure.message : ""}`.trim(),
    );
  });
  return application;
}

/** The application is going: every connection made with it is ended at the bank, and here. */
export async function endFeeds(
  ledger: Ledger,
  host: BankHost,
  application: StoredBankApplication,
): Promise<void> {
  const provider = await host.provider(application);
  for (const feed of ledger.feeds()) {
    await provider.endConsent(ledger.feedAccess(feed.id)!.session).catch(() => {});
    ledger.removeFeed(feed.id);
  }
}

/** The bank says the consent has run out, or was taken back: the user gives it again. */
export class ConsentExpired extends Error {}

export interface BankProvider {
  banks(country: string): Promise<Bank[]>;
  /**
   * Starts a consent. `url`: where the user gives it, at their bank, coming back with a code and
   * `state`. `code`: there is no bank to visit, and this completes it.
   */
  startConsent(input: {
    bank: Feed["bank"];
    state: string;
    validUntil: Date;
    /** A company's accounts are asked of the bank's business channel. */
    business: boolean;
  }): Promise<{ url: string } | { code: string }>;
  finishConsent(
    code: string,
  ): Promise<{ session: string; validUntil: number; accounts: RemoteAccount[] }>;
  /** An account's lines from `from` on (as far back as the bank gives, the first time). */
  lines(input: {
    session: string;
    account: string;
    from: string;
    first: boolean;
    digits: number;
  }): Promise<{ booked: ImportLine[]; pending: PendingLine[] }>;
  endConsent(session: string): Promise<void>;
}

const DAY = 86_400_000;
/** PSD2 lets a consent run 180 days; the provider shortens it to what the bank allows. */
const CONSENT_MS = 180 * DAY;
const FIRST_HISTORY_MS = 365 * DAY;
/** A sync asks again for the last days: a line booked late isn't missed, and none is added twice. */
const OVERLAP_MS = 7 * DAY;
const MAX_LINES = 20_000;

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export async function syncFeed(
  ledger: Ledger,
  provider: BankProvider,
  actor: LedgerRequest["actor"],
  id: string,
  now: number,
): Promise<void> {
  const feed = ledger.feedAccess(id);
  if (!feed) throw new LedgerError(404, "not_found", "The connection isn't there.");
  const first = feed.lastSyncedAt === null;
  const from = day(first ? now - FIRST_HISTORY_MS : Date.parse(feed.lastSyncedAt!) - OVERLAP_MS);
  try {
    const { booked, pending } = await provider.lines({
      session: feed.session,
      account: feed.remote,
      from,
      first,
      digits: minorDigits(feed.currency),
    });
    for (let at = 0; at < booked.length; at += MAX_LINES)
      ledger.importLines(actor, {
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
    ledger.feedSynced(id, {
      at: now,
      pending,
      historyFrom: booked.reduce<string | null>(
        (min, line) => (min === null || line.bookedOn < min ? line.bookedOn : min),
        null,
      ),
    });
  } catch (error) {
    if (error instanceof LedgerError) throw error;
    ledger.feedSynced(id, {
      at: now,
      error: error instanceof Error ? error.message : String(error),
      expired: error instanceof ConsentExpired,
    });
  }
}

/** Every connection that still has its consent: what the schedule runs. */
export async function syncFeeds(
  ledger: Ledger,
  host: BankHost,
  application: StoredBankApplication | null,
  actor: LedgerRequest["actor"],
  now: number,
): Promise<void> {
  if (!application) return;
  const provider = await host.provider(application);
  for (const feed of ledger.feeds())
    if (feed.status !== "expired") await syncFeed(ledger, provider, actor, feed.id, now);
}

/**
 * The consent was given: each of its accounts feeds a ledger account (the one asked for, else the
 * one with its IBAN, else a new one), and is synced for the first time.
 */
export async function completeConsent(
  ledger: Ledger,
  provider: BankProvider,
  actor: LedgerRequest["actor"],
  code: string,
  { bank, accountId }: ConnectBank,
  now: number,
): Promise<Feed[]> {
  const consent = await provider.finishConsent(code);
  const accounts = ledger.accounts();
  // Each bank account's ledger account, where it has one: all checked before any is fed.
  const theirs = consent.accounts.map((remote) => {
    const id =
      (consent.accounts.length === 1 ? accountId : undefined) ??
      (remote.iban ? ledger.accountByNumber(remote.iban) : null);
    const held = accounts.find((a) => a.id === id);
    if (held && held.currency !== remote.currency)
      throw new LedgerError(
        400,
        "invalid",
        `${held.name} is in ${held.currency}, and the bank's account is in ${remote.currency}.`,
      );
    return id;
  });
  // Every account and feed is made before the first sync waits on the bank: another consent
  // completing meanwhile finds them, and makes none of them twice.
  const feeds = consent.accounts.map((remote, i) =>
    ledger.saveFeed({
      accountId:
        theirs[i] ??
        ledger.createAccount(actor, {
          name: remote.name ?? bank.name,
          kind: remote.kind,
          currency: remote.currency,
          institution: bank.name,
          number: remote.iban,
          openingMinor: 0,
        }).data.id,
      bank,
      session: consent.session,
      remote: remote.uid,
      remoteHash: remote.hash,
      validUntil: consent.validUntil,
    }),
  );
  for (const feed of feeds) await syncFeed(ledger, provider, actor, feed.id, now);
  return ledger.feeds();
}

export type FeedRequest = LedgerRequest & {
  /** What the bank sends back with the user, minted and kept by whoever serves the request. */
  state: string;
  now: number;
  /** The application of the account that owns the workspace: none until they bring one. */
  application: StoredBankApplication | null;
};

/** The `complete` route's body: the bank's code, and what the consent was asked for. */
export const completeConsentSchema = connectBankSchema.extend({
  code: z.string().min(1).max(2000),
});

const ok = (data: unknown, status = 200): LedgerResponse => ({ status, body: { data } });

const fail = (status: number, code: string, message: string): LedgerResponse => ({
  status,
  body: { error: { code, message } },
});

function feedFailure(error: unknown): LedgerResponse {
  if (error instanceof LedgerError) return fail(error.status, error.code, error.message);
  if (error instanceof z.ZodError) return fail(400, "invalid", "Invalid request.");
  return fail(
    502,
    "bank",
    error instanceof Error ? error.message : "The bank connection failed. Try again.",
  );
}

type FeedCall = { ledger: Ledger; host: BankHost; request: FeedRequest };

async function ownersProvider({ host, request }: FeedCall): Promise<BankProvider> {
  if (!request.application)
    throw new LedgerError(
      409,
      "no_bank_application",
      request.role === "owner"
        ? "Add your Enable Banking application first."
        : "This workspace's owner hasn't added their Enable Banking application yet.",
    );
  return host.provider(request.application);
}

const countrySchema = z
  .string()
  .regex(/^[A-Z]{2}$/)
  .default("BE");

async function listBanks(call: FeedCall) {
  const provider = await ownersProvider(call);
  const country = call.request.query.get("country") ?? undefined;
  return ok(await provider.banks(countrySchema.parse(country)));
}

async function startConnection(call: FeedCall) {
  const { ledger, request } = call;
  const input = connectBankSchema.parse(request.body);
  const provider = await ownersProvider(call);
  const started = await provider.startConsent({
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
          feeds: await completeConsent(
            ledger,
            provider,
            request.actor,
            started.code,
            input,
            request.now,
          ),
        };
  return ok(answer, 201);
}

async function completeConnection(call: FeedCall) {
  const { ledger, request } = call;
  const { code, ...input } = completeConsentSchema.parse(request.body);
  const provider = await ownersProvider(call);
  return ok(await completeConsent(ledger, provider, request.actor, code, input, request.now), 201);
}

async function syncConnections(call: FeedCall) {
  const { ledger, host, request } = call;
  const { actor, application, now } = request;
  const only = z.object({ id: z.string().max(64).optional() }).parse(request.body ?? {}).id;
  if (only) await syncFeed(ledger, await ownersProvider(call), actor, only, now);
  else await syncFeeds(ledger, host, application, actor, now);
  return ok(ledger.feeds());
}

async function disconnect(call: FeedCall, id: string) {
  const { ledger } = call;
  const feed = ledger.feedAccess(id);
  if (!feed) throw new LedgerError(404, "not_found", "The connection isn't there.");
  ledger.removeFeed(feed.id);
  const consentStillFeeds = ledger
    .feeds()
    .some((other) => ledger.feedAccess(other.id)?.session === feed.session);
  if (!consentStillFeeds)
    await ownersProvider(call)
      .then((provider) => provider.endConsent(feed.session))
      .catch(() => {});
  return ok(ledger.feeds());
}

const feedRoutes: Record<
  string,
  (call: FeedCall, id: string) => LedgerResponse | Promise<LedgerResponse>
> = {
  "GET banks": listBanks,
  "GET feeds": ({ ledger }) => ok(ledger.feeds()),
  "POST feeds": startConnection,
  "POST feeds/complete": completeConnection,
  "POST feeds/sync": syncConnections,
  "DELETE feeds/:id": disconnect,
};

/**
 * The connection routes of a workspace, or null for any other. `POST feeds/complete` is the
 * server's own, for when the bank sends the user back: it must never be reachable from outside.
 */
export async function handleFeedRequest(
  ledger: Ledger,
  host: BankHost,
  request: FeedRequest,
): Promise<LedgerResponse | null> {
  const { method } = request;
  const [resource, id, ...rest] = request.path;
  if ((resource !== "feeds" && resource !== "banks") || rest.length) return null;
  if (method !== "GET" && request.role === "viewer")
    return fail(403, "forbidden", "You can view this workspace, not change it.");
  ledger.seed(request.workspace.kind);

  const collection = `${method} ${resource}`;
  const answer = id
    ? (feedRoutes[`${collection}/${id}`] ?? feedRoutes[`${collection}/:id`])
    : feedRoutes[collection];
  if (!answer) return null;
  try {
    return await answer({ ledger, host, request }, id ?? "");
  } catch (error) {
    return feedFailure(error);
  }
}

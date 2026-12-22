import * as Option from "effect/Option";
import { readableItems } from "@otter/shared/schema";
import type { Scope } from "effect/Scope";
import { recordKey } from "@otter/contracts/formats";
import * as Data from "effect/Data";
import * as S from "effect/Schema";
import * as api from "@otter/contracts/accounting";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import {
  providerRefusal,
  retryAt,
  type ProviderFailure,
  attempt,
  evaluate,
  backendCache,
  broadcast,
  selectMailFile,
  getOtterUser,
  platform,
  relayRequest,
  serviceSession,
  utf8Encode,
} from "@otter/core/extension-kit";
/**
 * Otter Accounting's API (https://accounting.otterware.app), as the Otter account signed in
 * here: its session comes from the relay for the Otter session (`/v1/accounting/session`) and
 * stays in this device's secrets. A statement is read on the device, and only its lines are
 * sent. A cash entry made while Accounting can't be reached waits here and is sent later, once.
 */

import {
  API_VERSION,
  DEFAULT_API_URL,
  MAX_PROOF_BYTES,
  type CreateEntry,
  type Proof,
  type ApiSuccess,
} from "@otter/contracts/accounting";
import type { AccountingSessionResponse } from "@otter/contracts/relay";

import * as local from "./local.ts";

const API = `/api/${API_VERSION}`;
const SECRET = "otter-accounting";
const SIGN_IN = "Sign in to Otter to use Otter Accounting.";

/** Accounting didn't answer at all: what's kept here is shown, and a cash entry waits. */
class Unreachable extends Data.TaggedError("Unreachable")<{ message: string }> {}
const offline = () =>
  new Unreachable({
    message: "Could not reach Otter Accounting. Check your connection and try again.",
  });
const success = <T>(data: S.Decoder<T>) => S.Struct({ data });
const changed = <T>(data: S.Decoder<T>) => S.Struct({ data, batch: S.NullOr(S.String) });

const refusal = S.Struct({ error: S.Struct({ message: S.String }) });
const readRefusal = S.decodeUnknownOption(refusal);
const refused = (status: number, body?: unknown, retry: string | null = null) =>
  providerRefusal(
    status,
    status === 401
      ? "Otter Accounting didn't accept your Otter account. Try again."
      : (Option.getOrUndefined(readRefusal(body))?.error.message ??
          `Otter Accounting answered ${status}.`),
    retryAt(retry),
  );
const signedOut = () => Effect.fail(new Error(SIGN_IN));

const state = backendCache(() => ({
  online: undefined as (() => void) | undefined,
  flushPermit: Semaphore.makeUnsafe(1),
  credentials: serviceSession({
    key: SECRET,
    signInMessage: SIGN_IN,
    user: getOtterUser,
    exchange: () => relayRequest<AccountingSessionResponse>("POST", "/v1/accounting/session"),
  }),
}));

export const accountChanged = Effect.fnUntraced(function* () {
  const host = state();
  if (!(yield* host.credentials.clearIfChanged) || host !== state()) return;
  broadcast("otterAccounting:account", null);
  yield* local.forgetLists();
});

/** `type`: what a body that isn't JSON is (a proof's file). */
const call = Effect.fnUntraced(function* <T>(
  path: string,
  init: RequestInit & { type?: string },
  decode: (response: Response) => Effect.Effect<T, Error>,
  renewed?: { user: string; token: string },
): Effect.fn.Return<T, Error | Unreachable | ProviderFailure> {
  const host = state();
  const user = getOtterUser()?.id;
  const auth = renewed ?? (yield* host.credentials.get());
  const current = () => host === state() && auth.user === user && getOtterUser()?.id === user;
  if (!current()) return yield* signedOut();
  let received: Response | undefined;
  const exchange: Effect.Effect<T, Error | ProviderFailure | Unreachable, Scope> = Effect.gen(
    function* () {
      const signal = yield* Effect.abortSignal;
      const response = yield* attempt(() =>
        fetch(`${DEFAULT_API_URL}${path}`, {
          ...init,
          headers: {
            accept: "application/json",
            authorization: `Bearer ${auth.token}`,
            ...(init.body ? { "content-type": init.type ?? "application/json" } : {}),
          },
          credentials: "omit",
          redirect: "error",
          signal,
        }),
      ).pipe(Effect.mapError(() => (current() ? offline() : new Error(SIGN_IN))));
      received = response;
      if (!current() || (response.status === 401 && !renewed)) {
        if (response.body) yield* attempt(() => response.body!.cancel());
        if (!current()) return yield* signedOut();
        return yield* Effect.fail(refused(response.status));
      }
      if (!response.ok) {
        const body = yield* attempt(() => response.json()).pipe(Effect.orElseSucceed(() => null));
        if (!current()) return yield* signedOut();
        return yield* Effect.fail(
          refused(response.status, body, response.headers.get("retry-after")),
        );
      }
      const value = yield* decode(response);
      if (!current()) return yield* signedOut();
      if (!init.method) host.online?.();
      return value;
    },
  );
  const result = yield* exchange.pipe(
    Effect.map((value) => ({ renew: false as const, value })),
    Effect.catchTag("ProviderSignedOut", (failure) =>
      renewed ? Effect.fail(failure) : Effect.succeed({ renew: true as const }),
    ),
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: 60_000,
      orElse: () => {
        if (!current()) return signedOut();
        if (!received) return Effect.fail(offline());
        return Effect.fail(
          received.ok
            ? new DOMException("The operation was aborted due to timeout", "TimeoutError")
            : refused(received.status),
        );
      },
    }),
  );
  if (!result.renew) return result.value;
  const fresh = yield* host.credentials.get(auth.token);
  if (!current() || fresh.user !== auth.user) return yield* signedOut();
  return yield* call(path, init, decode, fresh);
});

const json = (response: Response): Effect.Effect<unknown, Error> => attempt(() => response.json());

/** What a list is kept under: its own path. A search isn't kept: there's no end of them. */
const read = Effect.fnUntraced(function* <T>(
  decode: (value: unknown) => Effect.Effect<T, S.SchemaError>,
  path: string,
) {
  const user = getOtterUser()?.id;
  const value = yield* call(path, {}, json);
  if (user !== getOtterUser()?.id) return yield* signedOut();
  const body = yield* decode(value);
  if (user && !/[?&](q|cursor)=/.test(path)) yield* local.saveList(user, path, value);
  return body;
});

const change = Effect.fnUntraced(function* <T>(
  decode: (value: unknown) => Effect.Effect<T, S.SchemaError>,
  method: string,
  path: string,
  body?: unknown,
  fromOutbox = false,
): Effect.fn.Return<T, Error | Unreachable | ProviderFailure> {
  const host = state();
  const encoded = yield* evaluate(() => (body === undefined ? undefined : JSON.stringify(body)));
  const result = yield* call(path, { method, body: encoded }, json);
  const decoded = yield* decode(result);
  if (!fromOutbox) host.online?.();
  return decoded;
}, Effect.uninterruptible);

const data = <T>(answer: Effect.Effect<ApiSuccess<T>, Error>) => Effect.map(answer, (v) => v.data);
const within = (workspace: string, rest: string) => `${API}/workspaces/${workspace}/${rest}`;

function search(query: Record<string, unknown> = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query).sort(([a], [b]) => (a < b ? -1 : 1)))
    if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  const text = params.toString();
  return text ? `?${text}` : "";
}

/** Each list the app shows, by where Accounting keeps it. */
const PATHS = {
  workspaces: () => `${API}/workspaces`,
  overview: (workspace: string) => within(workspace, "overview"),
  categories: (workspace: string) => within(workspace, "categories"),
  entries: (workspace: string, query?: Record<string, unknown>) =>
    within(workspace, `entries${search(query)}`),
};
// Ledger sums can exceed the limit for an individual entry.
const sum = S.Int;
const account = S.Struct({ ...api.accountSchema.fields, balanceMinor: sum });
const balances = S.mutable(S.Array(S.Struct({ currency: api.currencySchema, balanceMinor: sum })));
const tab = S.Struct({ ...api.tabSchema.fields, balances });
const forecastAnswer = S.Struct({
  ...api.forecastSchema.fields,
  expected: S.mutable(S.Array(S.Struct({ ...api.expectedSchema.fields, balanceMinor: sum }))),
  accounts: S.mutable(
    S.Array(
      S.Struct({
        ...api.accountForecastSchema.fields,
        balanceMinor: sum,
        lowestMinor: sum,
        leftMinor: S.NullOr(sum),
      }),
    ),
  ),
  month: S.mutable(
    S.Array(
      S.Struct({
        ...api.monthExpectedSchema.fields,
        seenInMinor: sum,
        seenOutMinor: sum,
        expectedInMinor: sum,
        expectedOutMinor: sum,
      }),
    ),
  ),
});
const lists = {
  workspaces: success(
    readableItems(S.StructWithRest(api.workspaceSchema, [S.Record(recordKey, S.Unknown)])),
  ),
  categories: success(
    readableItems(S.StructWithRest(api.categorySchema, [S.Record(recordKey, S.Unknown)])),
  ),
  overview: success(
    S.Struct({
      ...api.overviewSchema.fields,
      accounts: readableItems(S.StructWithRest(account, [S.Record(recordKey, S.Unknown)])),
      balances,
    }),
  ),
  entries: S.Struct({
    ...api.entryListSchema.fields,
    data: readableItems(S.StructWithRest(api.entrySchema, [S.Record(recordKey, S.Unknown)])),
    totals: S.mutable(
      S.Array(S.Struct({ ...api.currencyTotalSchema.fields, inMinor: sum, outMinor: sum })),
    ),
  }),
};
const savedList = <A>(data: S.Decoder<A>) => {
  const decode = S.decodeUnknownOption(S.Struct({ at: S.Finite, data }));
  return (value: unknown) => Option.getOrNull(decode(value));
};
const savedLists = {
  workspaces: savedList(lists.workspaces),
  categories: savedList(lists.categories),
  overview: savedList(lists.overview),
  entries: savedList(lists.entries),
};
const changedEntry = S.decodeUnknownEffect(changed(api.entrySchema));
const readWorkspaces = S.decodeUnknownEffect(lists.workspaces);
const readOverview = S.decodeUnknownEffect(lists.overview);
const readCategories = S.decodeUnknownEffect(lists.categories);
const readEntries = S.decodeUnknownEffect(lists.entries);
const readWorkspace = S.decodeUnknownEffect(success(api.workspaceSchema));
const readEmpty = S.decodeUnknownEffect(success(S.Null));
const readEntryDetail = S.decodeUnknownEffect(success(api.entryDetailSchema));
const readImportList = S.decodeUnknownEffect(
  success(readableItems(S.StructWithRest(api.importSchema, [S.Record(recordKey, S.Unknown)]))),
);
const readBatchList = S.decodeUnknownEffect(
  success(readableItems(S.StructWithRest(api.batchSchema, [S.Record(recordKey, S.Unknown)]))),
);
const changedAccount = S.decodeUnknownEffect(changed(account));
const changedCategory = S.decodeUnknownEffect(changed(api.categorySchema));
const changedEmpty = S.decodeUnknownEffect(changed(S.Null));
const readAnnotation = S.decodeUnknownEffect(changed(S.Struct({ changed: S.Int })));
const readImportPreview = S.decodeUnknownEffect(success(api.importPreviewSchema));
const changedImport = S.decodeUnknownEffect(changed(api.importSchema));
const readProofList = S.decodeUnknownEffect(
  success(readableItems(S.StructWithRest(api.proofSchema, [S.Record(recordKey, S.Unknown)]))),
);
const changedProof = S.decodeUnknownEffect(changed(api.proofSchema));
const readProofMatchList = S.decodeUnknownEffect(
  success(readableItems(S.StructWithRest(api.proofMatchSchema, [S.Record(recordKey, S.Unknown)]))),
);
const readMatched = S.decodeUnknownEffect(changed(S.Struct({ matched: S.Int })));
const readTabList = S.decodeUnknownEffect(
  success(readableItems(S.StructWithRest(tab, [S.Record(recordKey, S.Unknown)]))),
);
const changedTab = S.decodeUnknownEffect(changed(tab));
const readForecastAnswer = S.decodeUnknownEffect(success(forecastAnswer));
const readBankApplication = S.decodeUnknownEffect(success(api.bankApplicationSchema));
const readBankList = S.decodeUnknownEffect(
  success(readableItems(S.StructWithRest(api.bankSchema, [S.Record(recordKey, S.Unknown)]))),
);
const readFeedList = S.decodeUnknownEffect(
  success(readableItems(S.StructWithRest(api.feedSchema, [S.Record(recordKey, S.Unknown)]))),
);
const readConnectBankResponse = S.decodeUnknownEffect(success(api.connectBankResponseSchema));
const readRuleList = S.decodeUnknownEffect(
  success(readableItems(S.StructWithRest(api.ruleSchema, [S.Record(recordKey, S.Unknown)]))),
);
const readRulePreview = S.decodeUnknownEffect(success(api.rulePreviewSchema));
const changedRule = S.decodeUnknownEffect(
  changed(S.Struct({ rule: api.ruleSchema, applied: S.Int })),
);
const readTransferSuggestionList = S.decodeUnknownEffect(
  success(
    readableItems(S.StructWithRest(api.transferSuggestionSchema, [S.Record(recordKey, S.Unknown)])),
  ),
);
const readPaired = S.decodeUnknownEffect(changed(S.Struct({ paired: S.Int })));
const readReverted = S.decodeUnknownEffect(changed(S.Struct({ reverted: S.Int, skipped: S.Int })));
export type Kept = keyof typeof PATHS;

/** The list as it was last seen here, for before Accounting answers and when it can't. */
export const saved = Effect.fnUntraced(function* (
  what: Kept,
  workspace: string,
  query?: Record<string, unknown>,
) {
  const user = getOtterUser()?.id;
  if (!user) return null;
  const value = yield* local.savedList(user, PATHS[what](workspace, query));
  const saved = savedLists[what](value);
  return getOtterUser()?.id === user ? saved : null;
});

/** Accounting is there while you're signed in to Otter. */
export const status = () => ({ connected: getOtterUser() !== null });

export const workspaces = () => data(read(readWorkspaces, PATHS.workspaces()));
export const createWorkspace = (input: unknown) =>
  data(change(readWorkspace, "POST", PATHS.workspaces(), input));
export const renameWorkspace = (workspace: string, name: string) =>
  data(change(readWorkspace, "PATCH", `${API}/workspaces/${workspace}`, { name }));
export const deleteWorkspace = (workspace: string) =>
  data(change(readEmpty, "DELETE", `${API}/workspaces/${workspace}`));

export const overview = (workspace: string) => data(read(readOverview, PATHS.overview(workspace)));
export const categories = (workspace: string) =>
  data(read(readCategories, PATHS.categories(workspace)));
export const entries = (workspace: string, query: Record<string, unknown>) =>
  read(readEntries, PATHS.entries(workspace, query));
export const entry = (workspace: string, id: string) =>
  data(read(readEntryDetail, within(workspace, `entries/${id}`)));
export const imports = (workspace: string) =>
  data(read(readImportList, within(workspace, "imports")));
export const history = (workspace: string) =>
  data(read(readBatchList, within(workspace, "history")));

export const createAccount = (workspace: string, input: unknown) =>
  change(changedAccount, "POST", within(workspace, "accounts"), input);
export const updateAccount = (workspace: string, id: string, patch: unknown) =>
  change(changedAccount, "PATCH", within(workspace, `accounts/${id}`), patch);
export const createCategory = (workspace: string, input: unknown) =>
  change(changedCategory, "POST", within(workspace, "categories"), input);
export const updateCategory = (workspace: string, id: string, patch: unknown) =>
  change(changedCategory, "PATCH", within(workspace, `categories/${id}`), patch);

export const amendEntry = (workspace: string, id: string, patch: unknown) =>
  change(changedEntry, "PATCH", within(workspace, `entries/${id}`), patch);
export const removeEntry = (workspace: string, id: string) =>
  change(changedEmpty, "DELETE", within(workspace, `entries/${id}`));
export const annotate = (workspace: string, ids: string[], set: unknown) =>
  change(readAnnotation, "PATCH", within(workspace, "entries"), {
    ids,
    set,
  });

export const previewImport = (workspace: string, input: unknown) =>
  data(change(readImportPreview, "POST", within(workspace, "imports/preview"), input));
export const importLines = (workspace: string, input: unknown) =>
  change(changedImport, "POST", within(workspace, "imports"), input);

type ProofFile = { name: string; type: string; bytes: Uint8Array };

/** Keeps a file as proof, attached to `entryId` or waiting to be matched. The same file again is the same proof. */
export const addProof = Effect.fnUntraced(function* (
  workspace: string,
  file: ProofFile,
  more: { entryId?: string; source?: Proof["source"]; origin?: Record<string, string> } = {},
) {
  if (file.bytes.length > MAX_PROOF_BYTES)
    return yield* Effect.fail(new Error(`${file.name} is over 25 MB.`));
  return yield* call(
    within(
      workspace,
      `proofs${search({
        name: file.name,
        entry: more.entryId,
        source: more.source,
        origin: more.origin && JSON.stringify(more.origin),
      })}`,
    ),
    {
      method: "POST",
      body: file.bytes as BodyInit,
      type: file.type || "application/octet-stream",
    },
    json,
  ).pipe(Effect.flatMap(changedProof), Effect.uninterruptible);
});

const escaped = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * An email's attachment, or the email itself as a page, as proof. Only that leaves the mailbox,
 * with where it came from, so the message can be found again.
 */
export const proofFromMessage = Effect.fnUntraced(function* (
  workspace: string,
  from: { accountId: string; messageId: string; attachmentId?: string },
  entryId?: string,
) {
  const host = state();
  const user = getOtterUser()?.id;
  const message = yield* Effect.flatten(evaluate(() => selectMailFile(from)));
  if (!user || user !== getOtterUser()?.id || host !== state())
    return yield* Effect.fail(new Error(SIGN_IN));
  const origin = { accountId: from.accountId, messageId: from.messageId, subject: message.subject };
  if (!message.attachment)
    return yield* addProof(
      workspace,
      {
        name: `${
          message.subject
            .replace(/[\\/:*?"<>|]+/g, " ")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 150) || "Email"
        }.html`,
        type: "text/html",
        bytes: utf8Encode(
          `<!doctype html><meta charset="utf-8"><title>${escaped(message.subject)}</title>${
            message.bodyHtml ?? `<pre>${escaped(message.bodyText ?? "")}</pre>`
          }`,
        ),
      },
      { entryId, source: "mail", origin },
    );
  const { filename, mimeType, bytes } = message.attachment;
  return yield* addProof(
    workspace,
    { name: filename, type: mimeType, bytes },
    { entryId, source: "mail", origin },
  );
});

export const proofs = (workspace: string, unmatched = false) =>
  data(read(readProofList, within(workspace, `proofs${unmatched ? "?unmatched=1" : ""}`)));
export const removeProof = (workspace: string, id: string) =>
  change(changedEmpty, "DELETE", within(workspace, `proofs/${id}`));
/** Notes what a proof says (its total, day and issuer), or with null that nothing is known. */
export const describeProof = (workspace: string, id: string, says: unknown) =>
  change(changedProof, "PATCH", within(workspace, `proofs/${id}`), { says });
/** Each waiting proof that has been read, with the one entry it looks to be for. */
export const proofMatches = (workspace: string) =>
  data(read(readProofMatchList, within(workspace, "proof-matches")));
export const matchProofs = (workspace: string, pairs: unknown) =>
  change(readMatched, "POST", within(workspace, "proof-matches"), { pairs });

/** Money owed between the workspace and someone, each with what its entries add up to. */
export const tabs = (workspace: string) => data(read(readTabList, within(workspace, "tabs")));
export const createTab = (workspace: string, input: unknown) =>
  change(changedTab, "POST", within(workspace, "tabs"), input);
export const updateTab = (workspace: string, id: string, patch: unknown) =>
  change(changedTab, "PATCH", within(workspace, `tabs/${id}`), patch);

/** What recurs in the ledger, and where it takes each account over the next `days`. */
export const forecast = (workspace: string, days = 60) =>
  data(read(readForecastAnswer, within(workspace, `forecast?days=${days}`)));
/** `off`: this series isn't one to expect. */
export const setRecurring = (workspace: string, id: string, off: boolean) =>
  change(changedEmpty, "PATCH", within(workspace, `recurring/${id}`), { off });

export const proofBytes = Effect.fnUntraced(function* (workspace: string, id: string) {
  return yield* call(within(workspace, `proofs/${id}/content`), {}, (response) =>
    attempt(() => response.arrayBuffer()).pipe(Effect.map((bytes) => new Uint8Array(bytes))),
  );
});

/** Opens a proof's file, as the app opens an attachment. */
export const openProof = Effect.fnUntraced(function* (
  workspace: string,
  id: string,
  name: string,
  files: ReturnType<typeof platform>["userFiles"] = platform().userFiles,
) {
  const bytes = yield* proofBytes(workspace, id);
  yield* attempt(() => files.open(name, bytes));
});

/** The account's own Enable Banking application: one, for every workspace it owns. */
export const bankApplication = () => data(read(readBankApplication, `${API}/bank`));
/** The key goes to Accounting, which seals it, and is never read back. */
export const setBankApplication = (input: unknown) =>
  data(change(readBankApplication, "PUT", `${API}/bank`, input));
export const removeBankApplication = () =>
  data(change(readBankApplication, "DELETE", `${API}/bank`));
export const banks = (workspace: string, country: string) =>
  data(read(readBankList, within(workspace, `banks?country=${country}`)));
export const feeds = (workspace: string) => data(read(readFeedList, within(workspace, "feeds")));
export const connectBank = (workspace: string, input: unknown) =>
  data(change(readConnectBankResponse, "POST", within(workspace, "feeds"), input));
export const syncFeeds = (workspace: string, id?: string) =>
  data(change(readFeedList, "POST", within(workspace, "feeds/sync"), id ? { id } : {}));
export const disconnectBank = (workspace: string, id: string) =>
  data(change(readFeedList, "DELETE", within(workspace, `feeds/${id}`)));

export const rules = (workspace: string) => data(read(readRuleList, within(workspace, "rules")));
export const previewRule = (workspace: string, match: unknown) =>
  data(change(readRulePreview, "POST", within(workspace, "rules/preview"), match));
export const createRule = (workspace: string, input: unknown) =>
  change(changedRule, "POST", within(workspace, "rules"), input);
export const removeRule = (workspace: string, id: string) =>
  change(changedEmpty, "DELETE", within(workspace, `rules/${id}`));

export const transfers = (workspace: string) =>
  data(read(readTransferSuggestionList, within(workspace, "transfers")));
export const pairTransfers = (workspace: string, pairs: [string, string][]) =>
  change(readPaired, "POST", within(workspace, "transfers"), {
    pairs,
  });
export const unpairTransfer = (workspace: string, id: string) =>
  change(changedEmpty, "DELETE", within(workspace, `transfers/${id}`));
export const addCounterpart = (workspace: string, entryId: string, accountId: string) =>
  change(changedEntry, "POST", within(workspace, "transfers/counterpart"), {
    entryId,
    accountId,
  });

export const undo = (workspace: string, batch: string) =>
  change(readReverted, "POST", within(workspace, "undo"), {
    batch,
  });

/**
 * Adds an entry. When Accounting can't be reached it waits here and `waiting` says so: its key
 * is what makes the later send add it once, however often it's tried.
 */
export const addEntry = Effect.fnUntraced(function* (workspace: string, input: CreateEntry) {
  const user = getOtterUser()?.id;
  return yield* change(changedEntry, "POST", within(workspace, "entries"), input).pipe(
    Effect.map((done) => ({ entry: done.data, batch: done.batch, waiting: false })),
    Effect.catchTag("Unreachable", (error) =>
      Effect.gen(function* () {
        if (!user || getOtterUser()?.id !== user) return yield* Effect.fail(error);
        yield* local.keepWaiting({ user, workspace, input, at: Date.now() });
        if (getOtterUser()?.id !== user)
          return yield* Effect.fail(new Error(SIGN_IN, { cause: error }));
        return { entry: null, batch: null, waiting: true };
      }),
    ),
  );
}, Effect.uninterruptible);

export const waiting = Effect.fnUntraced(function* (workspace: string) {
  const user = getOtterUser()?.id;
  if (!user) return [];
  const items = yield* local.waiting(user);
  return user === getOtterUser()?.id ? items.filter((w) => w.workspace === workspace) : [];
});

export const discardWaiting = (key: string) => {
  const user = getOtterUser()?.id;
  return user ? local.stopWaiting(user, key) : Effect.void;
};

export function onOnline(listener: () => void) {
  const host = state();
  host.online = listener;
  return () => {
    if (host.online === listener) host.online = undefined;
  };
}

/** Send in creation order. Keep refusals visible. Stop at the first network failure. */
export const flush = Effect.suspend(() =>
  state()
    .flushPermit.withPermitsIfAvailable(1)(
      Effect.gen(function* () {
        const user = getOtterUser()?.id;
        if (!user) return;
        const waiting = yield* local.waiting(user);
        let sent = false;
        for (const item of waiting) {
          if (getOtterUser()?.id !== user) return;
          if (item.error) continue;
          const result = yield* change(
            changedEntry,
            "POST",
            within(item.workspace, "entries"),
            item.input,
            true,
          ).pipe(
            Effect.as("sent" as const),
            Effect.catchTag("Unreachable", () => Effect.succeed("offline" as const)),
            Effect.catch((error) => Effect.succeed(error)),
          );
          if (getOtterUser()?.id !== user) return;
          if (result === "offline") break;
          if (result === "sent") yield* local.stopWaiting(user, item.input.key);
          else yield* local.keepWaiting({ ...item, error: result.message });
          sent = true;
        }
        if (sent && getOtterUser()?.id === user) broadcast("otterAccounting:changed", null);
      }).pipe(Effect.uninterruptible),
    )
    .pipe(Effect.asVoid),
);

/** Saves the export where the user chooses. False: they chose nowhere. */
export const exportFile = Effect.fnUntraced(function* (
  workspace: string,
  query: Record<string, unknown>,
  files: ReturnType<typeof platform>["userFiles"] = platform().userFiles,
) {
  const file = yield* call(within(workspace, `export${search(query)}`), {}, (response) =>
    Effect.gen(function* () {
      const name =
        /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ??
        `accounting.${query.format === "json" ? "json" : "csv"}`;
      return { name, bytes: utf8Encode(yield* attempt(() => response.text())) };
    }),
  );
  return yield* attempt(() => files.save(file.name, file.bytes));
});

import * as Data from "effect/Data";
import { z } from "zod";
import * as api from "@otter/contracts/accounting";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import {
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
const success = <T>(data: z.ZodType<T>) => z.object({ data });
const changed = <T>(data: z.ZodType<T>) => z.object({ data, batch: z.string().nullable() });
const changedEntry = changed(api.entrySchema);
const refusal = z.object({ error: z.object({ message: z.string() }) });
const refused = (status: number, body?: unknown) =>
  new Error(
    status === 401
      ? "Otter Accounting didn't accept your Otter account. Try again."
      : (refusal.safeParse(body).data?.error.message ?? `Otter Accounting answered ${status}.`),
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
): Effect.fn.Return<T, Error | Unreachable> {
  const host = state();
  const user = getOtterUser()?.id;
  const auth = renewed ?? (yield* host.credentials.get());
  const current = () => host === state() && auth.user === user && getOtterUser()?.id === user;
  if (!current()) return yield* signedOut();
  let received: Response | undefined;
  const exchange = Effect.gen(function* () {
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
      return { renew: true as const };
    }
    if (!response.ok) {
      const body = yield* attempt(() => response.json()).pipe(Effect.orElseSucceed(() => null));
      if (!current()) return yield* signedOut();
      return yield* Effect.fail(refused(response.status, body));
    }
    const value = yield* decode(response);
    if (!current()) return yield* signedOut();
    if (!init.method) host.online?.();
    return { renew: false as const, value };
  });
  const result = yield* exchange.pipe(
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
const read = Effect.fnUntraced(function* <T>(schema: z.ZodType<T>, path: string) {
  const user = getOtterUser()?.id;
  const value = yield* call(path, {}, json);
  if (user !== getOtterUser()?.id) return yield* signedOut();
  const body = yield* evaluate(() => schema.parse(value));
  if (user && !/[?&](q|cursor)=/.test(path)) yield* local.saveList(user, path, value);
  return body;
});

const change = Effect.fnUntraced(function* <T>(
  schema: z.ZodType<T>,
  method: string,
  path: string,
  body?: unknown,
  fromOutbox = false,
): Effect.fn.Return<T, Error | Unreachable> {
  const host = state();
  const encoded = yield* evaluate(() => (body === undefined ? undefined : JSON.stringify(body)));
  const result = yield* call(path, { method, body: encoded }, json);
  const decoded = yield* evaluate(() => schema.parse(result));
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
const records = <T>(item: z.ZodType<T>) =>
  z.array(z.unknown()).transform((values) =>
    values.flatMap((value) => {
      const parsed = item.safeParse(value);
      return parsed.success ? [parsed.data] : [];
    }),
  );
// Ledger sums can exceed the limit for an individual entry.
const sum = z.number().int();
const account = api.accountSchema.extend({ balanceMinor: sum });
const balances = z.array(z.object({ currency: api.currencySchema, balanceMinor: sum }));
const tab = api.tabSchema.extend({ balances });
const forecastAnswer = api.forecastSchema.extend({
  expected: api.expectedSchema.extend({ balanceMinor: sum }).array(),
  accounts: api.accountForecastSchema
    .extend({
      balanceMinor: sum,
      lowestMinor: sum,
      leftMinor: sum.nullable(),
    })
    .array(),
  month: api.monthExpectedSchema
    .extend({
      seenInMinor: sum,
      seenOutMinor: sum,
      expectedInMinor: sum,
      expectedOutMinor: sum,
    })
    .array(),
});
const lists = {
  workspaces: success(records(api.workspaceSchema.loose())),
  categories: success(records(api.categorySchema.loose())),
  overview: success(api.overviewSchema.extend({ accounts: records(account.loose()), balances })),
  entries: api.entryListSchema.extend({
    data: records(api.entrySchema.loose()),
    totals: api.currencyTotalSchema.extend({ inMinor: sum, outMinor: sum }).array(),
  }),
};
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
  const saved = z.object({ at: z.number(), data: lists[what] }).safeParse(value).data ?? null;
  return getOtterUser()?.id === user ? saved : null;
});

/** Accounting is there while you're signed in to Otter. */
export const status = () => ({ connected: getOtterUser() !== null });

export const workspaces = () => data(read(lists.workspaces, PATHS.workspaces()));
export const createWorkspace = (input: unknown) =>
  data(change(success(api.workspaceSchema), "POST", PATHS.workspaces(), input));
export const renameWorkspace = (workspace: string, name: string) =>
  data(change(success(api.workspaceSchema), "PATCH", `${API}/workspaces/${workspace}`, { name }));
export const deleteWorkspace = (workspace: string) =>
  data(change(success(z.null()), "DELETE", `${API}/workspaces/${workspace}`));

export const overview = (workspace: string) =>
  data(read(lists.overview, PATHS.overview(workspace)));
export const categories = (workspace: string) =>
  data(read(lists.categories, PATHS.categories(workspace)));
export const entries = (workspace: string, query: Record<string, unknown>) =>
  read(lists.entries, PATHS.entries(workspace, query));
export const entry = (workspace: string, id: string) =>
  data(read(success(api.entryDetailSchema), within(workspace, `entries/${id}`)));
export const imports = (workspace: string) =>
  data(read(success(records(api.importSchema.loose())), within(workspace, "imports")));
export const history = (workspace: string) =>
  data(read(success(records(api.batchSchema.loose())), within(workspace, "history")));

export const createAccount = (workspace: string, input: unknown) =>
  change(changed(account), "POST", within(workspace, "accounts"), input);
export const updateAccount = (workspace: string, id: string, patch: unknown) =>
  change(changed(account), "PATCH", within(workspace, `accounts/${id}`), patch);
export const createCategory = (workspace: string, input: unknown) =>
  change(changed(api.categorySchema), "POST", within(workspace, "categories"), input);
export const updateCategory = (workspace: string, id: string, patch: unknown) =>
  change(changed(api.categorySchema), "PATCH", within(workspace, `categories/${id}`), patch);

export const amendEntry = (workspace: string, id: string, patch: unknown) =>
  change(changedEntry, "PATCH", within(workspace, `entries/${id}`), patch);
export const removeEntry = (workspace: string, id: string) =>
  change(changed(z.null()), "DELETE", within(workspace, `entries/${id}`));
export const annotate = (workspace: string, ids: string[], set: unknown) =>
  change(changed(z.object({ changed: z.number().int() })), "PATCH", within(workspace, "entries"), {
    ids,
    set,
  });

export const previewImport = (workspace: string, input: unknown) =>
  data(
    change(success(api.importPreviewSchema), "POST", within(workspace, "imports/preview"), input),
  );
export const importLines = (workspace: string, input: unknown) =>
  change(changed(api.importSchema), "POST", within(workspace, "imports"), input);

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
  ).pipe(
    Effect.flatMap((value) => evaluate(() => changed(api.proofSchema).parse(value))),
    Effect.uninterruptible,
  );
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
  data(
    read(
      success(records(api.proofSchema.loose())),
      within(workspace, `proofs${unmatched ? "?unmatched=1" : ""}`),
    ),
  );
export const removeProof = (workspace: string, id: string) =>
  change(changed(z.null()), "DELETE", within(workspace, `proofs/${id}`));
/** Notes what a proof says (its total, day and issuer), or with null that nothing is known. */
export const describeProof = (workspace: string, id: string, says: unknown) =>
  change(changed(api.proofSchema), "PATCH", within(workspace, `proofs/${id}`), { says });
/** Each waiting proof that has been read, with the one entry it looks to be for. */
export const proofMatches = (workspace: string) =>
  data(read(success(records(api.proofMatchSchema.loose())), within(workspace, "proof-matches")));
export const matchProofs = (workspace: string, pairs: unknown) =>
  change(
    changed(z.object({ matched: z.number().int() })),
    "POST",
    within(workspace, "proof-matches"),
    { pairs },
  );

/** Money owed between the workspace and someone, each with what its entries add up to. */
export const tabs = (workspace: string) =>
  data(read(success(records(tab.loose())), within(workspace, "tabs")));
export const createTab = (workspace: string, input: unknown) =>
  change(changed(tab), "POST", within(workspace, "tabs"), input);
export const updateTab = (workspace: string, id: string, patch: unknown) =>
  change(changed(tab), "PATCH", within(workspace, `tabs/${id}`), patch);

/** What recurs in the ledger, and where it takes each account over the next `days`. */
export const forecast = (workspace: string, days = 60) =>
  data(read(success(forecastAnswer), within(workspace, `forecast?days=${days}`)));
/** `off`: this series isn't one to expect. */
export const setRecurring = (workspace: string, id: string, off: boolean) =>
  change(changed(z.null()), "PATCH", within(workspace, `recurring/${id}`), { off });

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
export const bankApplication = () => data(read(success(api.bankApplicationSchema), `${API}/bank`));
/** The key goes to Accounting, which seals it, and is never read back. */
export const setBankApplication = (input: unknown) =>
  data(change(success(api.bankApplicationSchema), "PUT", `${API}/bank`, input));
export const removeBankApplication = () =>
  data(change(success(api.bankApplicationSchema), "DELETE", `${API}/bank`));
export const banks = (workspace: string, country: string) =>
  data(
    read(success(records(api.bankSchema.loose())), within(workspace, `banks?country=${country}`)),
  );
export const feeds = (workspace: string) =>
  data(read(success(records(api.feedSchema.loose())), within(workspace, "feeds")));
export const connectBank = (workspace: string, input: unknown) =>
  data(change(success(api.connectBankResponseSchema), "POST", within(workspace, "feeds"), input));
export const syncFeeds = (workspace: string, id?: string) =>
  data(
    change(
      success(records(api.feedSchema.loose())),
      "POST",
      within(workspace, "feeds/sync"),
      id ? { id } : {},
    ),
  );
export const disconnectBank = (workspace: string, id: string) =>
  data(
    change(success(records(api.feedSchema.loose())), "DELETE", within(workspace, `feeds/${id}`)),
  );

export const rules = (workspace: string) =>
  data(read(success(records(api.ruleSchema.loose())), within(workspace, "rules")));
export const previewRule = (workspace: string, match: unknown) =>
  data(change(success(api.rulePreviewSchema), "POST", within(workspace, "rules/preview"), match));
export const createRule = (workspace: string, input: unknown) =>
  change(
    changed(z.object({ rule: api.ruleSchema, applied: z.number().int() })),
    "POST",
    within(workspace, "rules"),
    input,
  );
export const removeRule = (workspace: string, id: string) =>
  change(changed(z.null()), "DELETE", within(workspace, `rules/${id}`));

export const transfers = (workspace: string) =>
  data(
    read(success(records(api.transferSuggestionSchema.loose())), within(workspace, "transfers")),
  );
export const pairTransfers = (workspace: string, pairs: [string, string][]) =>
  change(changed(z.object({ paired: z.number().int() })), "POST", within(workspace, "transfers"), {
    pairs,
  });
export const unpairTransfer = (workspace: string, id: string) =>
  change(changed(z.null()), "DELETE", within(workspace, `transfers/${id}`));
export const addCounterpart = (workspace: string, entryId: string, accountId: string) =>
  change(changedEntry, "POST", within(workspace, "transfers/counterpart"), {
    entryId,
    accountId,
  });

export const undo = (workspace: string, batch: string) =>
  change(
    changed(z.object({ reverted: z.number().int(), skipped: z.number().int() })),
    "POST",
    within(workspace, "undo"),
    {
      batch,
    },
  );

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

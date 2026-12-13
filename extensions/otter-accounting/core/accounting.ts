import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import {
  attempt,
  backendCache,
  broadcast,
  cachedMessage,
  fromBase64,
  getAttachmentData,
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
  type Account,
  type ApiChanged,
  type ApiError,
  type ApiSuccess,
  type Bank,
  type BankApplication,
  type Batch,
  type Category,
  type ConnectBankResponse,
  type CreateEntry,
  type Entry,
  type EntryDetail,
  type EntryList,
  type Feed,
  type Import,
  type ImportPreview,
  type Overview,
  type Forecast,
  type Proof,
  type ProofMatch,
  type Tab,
  type Rule,
  type RulePreview,
  type TransferSuggestion,
  type Workspace,
} from "@otter/contracts/accounting";
import type { AccountingSessionResponse } from "@otter/contracts/relay";
import type { SavedList } from "../shared/operations.ts";
import * as local from "./local.ts";

const API = `/api/${API_VERSION}`;
const SECRET = "otter-accounting";
const SIGN_IN = "Sign in to Otter to use Otter Accounting.";

/** Accounting didn't answer at all: what's kept here is shown, and a cash entry waits. */
class Unreachable extends Error {}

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

export async function accountChanged(): Promise<void> {
  const host = state();
  if (!(await Effect.runPromise(host.credentials.clearIfChanged)) || host !== state()) return;
  broadcast("otterAccounting:account", null);
  await local.forgetLists();
}

/** `type`: what a body that isn't JSON is (a proof's file). */
async function call<T>(
  path: string,
  init: RequestInit & { type?: string },
  decode: (response: Response) => Promise<T> = (response) => response.json(),
  renewed?: { user: string; token: string },
): Promise<T> {
  const host = state();
  const user = getOtterUser()?.id;
  const auth = renewed ?? (await Effect.runPromise(host.credentials.get()));
  const current = () => host === state() && auth.user === user && getOtterUser()?.id === user;
  if (!current()) throw new Error(SIGN_IN);
  let response: Response;
  try {
    response = await fetch(`${DEFAULT_API_URL}${path}`, {
      ...init,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${auth.token}`,
        ...(init.body ? { "content-type": init.type ?? "application/json" } : {}),
      },
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    if (!current()) throw new Error(SIGN_IN);
    throw new Unreachable("Could not reach Otter Accounting. Check your connection and try again.");
  }
  if (!current()) {
    await response.body?.cancel();
    throw new Error(SIGN_IN);
  }
  if (response.status === 401 && !renewed) {
    await response.body?.cancel();
    if (!current()) throw new Error(SIGN_IN);
    const fresh = await Effect.runPromise(host.credentials.get(auth.token));
    if (!current() || fresh.user !== auth.user) throw new Error(SIGN_IN);
    return call(path, init, decode, fresh);
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as ApiError | null;
    if (!current()) throw new Error(SIGN_IN);
    if (response.status === 401)
      throw new Error("Otter Accounting didn't accept your Otter account. Try again.");
    throw new Error(body?.error?.message ?? `Otter Accounting answered ${response.status}.`);
  }
  const value = await decode(response);
  if (!current()) throw new Error(SIGN_IN);
  if (!init.method) host.online?.();
  return value;
}

/** What a list is kept under: its own path. A search isn't kept: there's no end of them. */
async function read<T>(path: string): Promise<T> {
  const user = getOtterUser()?.id;
  const body = await call<T>(path, {});
  if (user !== getOtterUser()?.id) throw new Error(SIGN_IN);
  if (user && !/[?&](q|cursor)=/.test(path)) local.saveList(user, path, body);
  return body;
}

async function change<T>(
  method: string,
  path: string,
  body?: unknown,
  fromOutbox = false,
): Promise<T> {
  const host = state();
  const result = await call<T>(path, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!fromOutbox) host.online?.();
  return result;
}

const data = async <T>(answer: Promise<ApiSuccess<T>>) => (await answer).data;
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
export type Kept = keyof typeof PATHS;

/** The list as it was last seen here, for before Accounting answers and when it can't. */
export async function saved(
  what: Kept,
  workspace: string,
  query?: Record<string, unknown>,
): Promise<{ at: number; data: SavedList } | null> {
  const user = getOtterUser()?.id;
  if (!user) return null;
  const saved = await local.savedList<SavedList>(user, PATHS[what](workspace, query));
  return getOtterUser()?.id === user ? saved : null;
}

/** Accounting is there while you're signed in to Otter. */
export const status = () => ({ connected: getOtterUser() !== null });

export const workspaces = () => data(read<ApiSuccess<Workspace[]>>(PATHS.workspaces()));
export const createWorkspace = (input: unknown) =>
  data(change<ApiSuccess<Workspace>>("POST", PATHS.workspaces(), input));
export const renameWorkspace = (workspace: string, name: string) =>
  data(change<ApiSuccess<Workspace>>("PATCH", `${API}/workspaces/${workspace}`, { name }));
export const deleteWorkspace = (workspace: string) =>
  data(change<ApiSuccess<null>>("DELETE", `${API}/workspaces/${workspace}`));

export const overview = (workspace: string) =>
  data(read<ApiSuccess<Overview>>(PATHS.overview(workspace)));
export const categories = (workspace: string) =>
  data(read<ApiSuccess<Category[]>>(PATHS.categories(workspace)));
export const entries = (workspace: string, query: Record<string, unknown>) =>
  read<EntryList>(PATHS.entries(workspace, query));
export const entry = (workspace: string, id: string) =>
  data(read<ApiSuccess<EntryDetail>>(within(workspace, `entries/${id}`)));
export const imports = (workspace: string) =>
  data(read<ApiSuccess<Import[]>>(within(workspace, "imports")));
export const history = (workspace: string) =>
  data(read<ApiSuccess<Batch[]>>(within(workspace, "history")));

export const createAccount = (workspace: string, input: unknown) =>
  change<ApiChanged<Account>>("POST", within(workspace, "accounts"), input);
export const updateAccount = (workspace: string, id: string, patch: unknown) =>
  change<ApiChanged<Account>>("PATCH", within(workspace, `accounts/${id}`), patch);
export const createCategory = (workspace: string, input: unknown) =>
  change<ApiChanged<Category>>("POST", within(workspace, "categories"), input);
export const updateCategory = (workspace: string, id: string, patch: unknown) =>
  change<ApiChanged<Category>>("PATCH", within(workspace, `categories/${id}`), patch);

export const amendEntry = (workspace: string, id: string, patch: unknown) =>
  change<ApiChanged<Entry>>("PATCH", within(workspace, `entries/${id}`), patch);
export const removeEntry = (workspace: string, id: string) =>
  change<ApiChanged<null>>("DELETE", within(workspace, `entries/${id}`));
export const annotate = (workspace: string, ids: string[], set: unknown) =>
  change<ApiChanged<{ changed: number }>>("PATCH", within(workspace, "entries"), { ids, set });

export const previewImport = (workspace: string, input: unknown) =>
  data(change<ApiSuccess<ImportPreview>>("POST", within(workspace, "imports/preview"), input));
export const importLines = (workspace: string, input: unknown) =>
  change<ApiChanged<Import>>("POST", within(workspace, "imports"), input);

type ProofFile = { name: string; type: string; bytes: Uint8Array };

/** Keeps a file as proof, attached to `entryId` or waiting to be matched. The same file again is the same proof. */
export async function addProof(
  workspace: string,
  file: ProofFile,
  more: { entryId?: string; source?: Proof["source"]; origin?: Record<string, string> } = {},
): Promise<ApiChanged<Proof>> {
  if (file.bytes.length > MAX_PROOF_BYTES) throw new Error(`${file.name} is over 25 MB.`);
  return call<ApiChanged<Proof>>(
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
  );
}

const escaped = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * An email's attachment, or the email itself as a page, as proof. Only that leaves the mailbox,
 * with where it came from, so the message can be found again.
 */
export async function proofFromMessage(
  workspace: string,
  from: { accountId: string; messageId: string; attachmentId?: string },
  entryId?: string,
): Promise<ApiChanged<Proof>> {
  const message = cachedMessage(from.accountId, from.messageId);
  if (!message) throw new Error("Open the email again and retry.");
  const origin = { accountId: from.accountId, messageId: from.messageId, subject: message.subject };
  if (!from.attachmentId)
    return addProof(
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
  const part = message.attachments.find((a) => a.id === from.attachmentId);
  if (!part) throw new Error("That attachment isn't on this email.");
  const host = state();
  const user = getOtterUser()?.id;
  const { base64 } = await getAttachmentData(from.accountId, from.messageId, part.id);
  if (!user || user !== getOtterUser()?.id || host !== state()) throw new Error(SIGN_IN);
  return addProof(
    workspace,
    {
      name: part.filename || "attachment",
      type: part.mimeType || "application/octet-stream",
      bytes: fromBase64(base64),
    },
    { entryId, source: "mail", origin },
  );
}

export const proofs = (workspace: string, unmatched = false) =>
  data(read<ApiSuccess<Proof[]>>(within(workspace, `proofs${unmatched ? "?unmatched=1" : ""}`)));
export const removeProof = (workspace: string, id: string) =>
  change<ApiChanged<null>>("DELETE", within(workspace, `proofs/${id}`));
/** Notes what a proof says (its total, day and issuer), or with null that nothing is known. */
export const describeProof = (workspace: string, id: string, says: unknown) =>
  change<ApiChanged<Proof>>("PATCH", within(workspace, `proofs/${id}`), { says });
/** Each waiting proof that has been read, with the one entry it looks to be for. */
export const proofMatches = (workspace: string) =>
  data(read<ApiSuccess<ProofMatch[]>>(within(workspace, "proof-matches")));
export const matchProofs = (workspace: string, pairs: unknown) =>
  change<ApiChanged<{ matched: number }>>("POST", within(workspace, "proof-matches"), { pairs });

/** Money owed between the workspace and someone, each with what its entries add up to. */
export const tabs = (workspace: string) => data(read<ApiSuccess<Tab[]>>(within(workspace, "tabs")));
export const createTab = (workspace: string, input: unknown) =>
  change<ApiChanged<Tab>>("POST", within(workspace, "tabs"), input);
export const updateTab = (workspace: string, id: string, patch: unknown) =>
  change<ApiChanged<Tab>>("PATCH", within(workspace, `tabs/${id}`), patch);

/** What recurs in the ledger, and where it takes each account over the next `days`. */
export const forecast = (workspace: string, days = 60) =>
  data(read<ApiSuccess<Forecast>>(within(workspace, `forecast?days=${days}`)));
/** `off`: this series isn't one to expect. */
export const setRecurring = (workspace: string, id: string, off: boolean) =>
  change<ApiChanged<null>>("PATCH", within(workspace, `recurring/${id}`), { off });

export async function proofBytes(workspace: string, id: string): Promise<Uint8Array> {
  return call(
    within(workspace, `proofs/${id}/content`),
    {},
    async (response) => new Uint8Array(await response.arrayBuffer()),
  );
}

/** Opens a proof's file, as the app opens an attachment. */
export async function openProof(
  workspace: string,
  id: string,
  name: string,
  files = platform().userFiles,
): Promise<void> {
  await files.open(name, await proofBytes(workspace, id));
}

/** The account's own Enable Banking application: one, for every workspace it owns. */
export const bankApplication = () => data(read<ApiSuccess<BankApplication>>(`${API}/bank`));
/** The key goes to Accounting, which seals it, and is never read back. */
export const setBankApplication = (input: unknown) =>
  data(change<ApiSuccess<BankApplication>>("PUT", `${API}/bank`, input));
export const removeBankApplication = () =>
  data(change<ApiSuccess<BankApplication>>("DELETE", `${API}/bank`));
export const banks = (workspace: string, country: string) =>
  data(read<ApiSuccess<Bank[]>>(within(workspace, `banks?country=${country}`)));
export const feeds = (workspace: string) =>
  data(read<ApiSuccess<Feed[]>>(within(workspace, "feeds")));
export const connectBank = (workspace: string, input: unknown) =>
  data(change<ApiSuccess<ConnectBankResponse>>("POST", within(workspace, "feeds"), input));
export const syncFeeds = (workspace: string, id?: string) =>
  data(change<ApiSuccess<Feed[]>>("POST", within(workspace, "feeds/sync"), id ? { id } : {}));
export const disconnectBank = (workspace: string, id: string) =>
  data(change<ApiSuccess<Feed[]>>("DELETE", within(workspace, `feeds/${id}`)));

export const rules = (workspace: string) =>
  data(read<ApiSuccess<Rule[]>>(within(workspace, "rules")));
export const previewRule = (workspace: string, match: unknown) =>
  data(change<ApiSuccess<RulePreview>>("POST", within(workspace, "rules/preview"), match));
export const createRule = (workspace: string, input: unknown) =>
  change<ApiChanged<{ rule: Rule; applied: number }>>("POST", within(workspace, "rules"), input);
export const removeRule = (workspace: string, id: string) =>
  change<ApiChanged<null>>("DELETE", within(workspace, `rules/${id}`));

export const transfers = (workspace: string) =>
  data(read<ApiSuccess<TransferSuggestion[]>>(within(workspace, "transfers")));
export const pairTransfers = (workspace: string, pairs: [string, string][]) =>
  change<ApiChanged<{ paired: number }>>("POST", within(workspace, "transfers"), { pairs });
export const unpairTransfer = (workspace: string, id: string) =>
  change<ApiChanged<null>>("DELETE", within(workspace, `transfers/${id}`));
export const addCounterpart = (workspace: string, entryId: string, accountId: string) =>
  change<ApiChanged<Entry>>("POST", within(workspace, "transfers/counterpart"), {
    entryId,
    accountId,
  });

export const undo = (workspace: string, batch: string) =>
  change<ApiChanged<{ reverted: number; skipped: number }>>("POST", within(workspace, "undo"), {
    batch,
  });

/**
 * Adds an entry. When Accounting can't be reached it waits here and `waiting` says so: its key
 * is what makes the later send add it once, however often it's tried.
 */
export async function addEntry(
  workspace: string,
  input: CreateEntry,
): Promise<{ entry: Entry | null; batch: string | null; waiting: boolean }> {
  const user = getOtterUser()?.id;
  try {
    const done = await change<ApiChanged<Entry>>("POST", within(workspace, "entries"), input);
    return { entry: done.data, batch: done.batch, waiting: false };
  } catch (error) {
    if (!(error instanceof Unreachable) || !user || getOtterUser()?.id !== user) throw error;
    await Effect.runPromise(local.keepWaiting({ user, workspace, input, at: Date.now() }));
    if (getOtterUser()?.id !== user) throw new Error(SIGN_IN, { cause: error });
    return { entry: null, batch: null, waiting: true };
  }
}

export async function waiting(workspace: string): Promise<local.Waiting[]> {
  const user = getOtterUser()?.id;
  if (!user) return [];
  const items = await Effect.runPromise(local.waiting(user));
  return user === getOtterUser()?.id ? items.filter((w) => w.workspace === workspace) : [];
}

export const discardWaiting = (key: string) => {
  const user = getOtterUser()?.id;
  return user ? Effect.runPromise(local.stopWaiting(user, key)) : Promise.resolve();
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
        let changed = false;
        for (const item of waiting) {
          if (getOtterUser()?.id !== user) return;
          if (item.error) continue;
          const result = yield* Effect.result(
            attempt(() => change("POST", within(item.workspace, "entries"), item.input, true)),
          );
          if (getOtterUser()?.id !== user) return;
          if (result._tag === "Failure") {
            if (result.failure instanceof Unreachable) break;
            yield* local.keepWaiting({ ...item, error: result.failure.message });
          } else yield* local.stopWaiting(user, item.input.key);
          changed = true;
        }
        if (changed && getOtterUser()?.id === user) broadcast("otterAccounting:changed", null);
      }),
    )
    .pipe(Effect.asVoid),
);

/** Saves the export where the user chooses. False: they chose nowhere. */
export async function exportFile(
  workspace: string,
  query: Record<string, unknown>,
  files = platform().userFiles,
): Promise<boolean> {
  const file = await call(within(workspace, `export${search(query)}`), {}, async (response) => {
    const name =
      /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ??
      `accounting.${query.format === "json" ? "json" : "csv"}`;
    return { name, bytes: utf8Encode(await response.text()) };
  });
  return files.save(file.name, file.bytes);
}

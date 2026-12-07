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
import {
  broadcast,
  fromBase64,
  getAttachmentData,
  getOtterUser,
  mailStore,
  platform,
  relayRequest,
  utf8Encode,
} from "@otter/core/extension-kit";

import * as local from "./local.ts";

const API = `/api/${API_VERSION}`;
const SECRET = "otter-accounting";
const SIGN_IN = "Sign in to Otter to use Otter Accounting.";

/** Accounting didn't answer at all: what's kept here is shown, and a cash entry waits. */
class Unreachable extends Error {}

type Saved = AccountingSessionResponse & { user: string };

async function savedSession(): Promise<Saved | null> {
  try {
    return JSON.parse((await platform().secrets.get(SECRET)) ?? "null") as Saved | null;
  } catch {
    return null;
  }
}

let exchanging: { user: string; session: Promise<Saved> } | null = null;

/**
 * Accounting's session for the Otter account signed in here: kept until it lapses (or
 * Accounting turns `stale` away), then asked of the relay again, once for everyone waiting.
 */
async function session(stale?: string): Promise<Saved> {
  const user = getOtterUser()?.id;
  if (!user) throw new Error(SIGN_IN);
  const saved = await savedSession();
  if (saved?.user === user && saved.token !== stale && saved.expiresAt > Date.now() + 60_000)
    return saved;
  if (exchanging?.user !== user) {
    const mine = {
      user,
      session: (async () => {
        const fresh = await relayRequest<AccountingSessionResponse>(
          "POST",
          "/v1/accounting/session",
        );
        const next = { token: fresh.token, expiresAt: fresh.expiresAt, user };
        // Signed out or into another account meanwhile: this one's session isn't kept.
        if (getOtterUser()?.id !== user) throw new Error(SIGN_IN);
        await platform().secrets.set(SECRET, JSON.stringify(next));
        return next;
      })().finally(() => exchanging === mine && (exchanging = null)),
    };
    exchanging = mine;
  }
  return exchanging.session;
}

/** Signed out of Otter, or into another account: the session and the lists kept here go. */
export async function accountChanged(): Promise<void> {
  const saved = await savedSession();
  if (saved && saved.user === getOtterUser()?.id) return;
  await platform().secrets.delete(SECRET);
  await local.forgetLists();
  broadcast("otterAccounting:account", null);
}

/** `type`: what a body that isn't JSON is (a proof's file). */
async function call(
  path: string,
  init: RequestInit & { type?: string },
  renewed = false,
): Promise<Response> {
  const auth = await session();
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
    throw new Unreachable("Could not reach Otter Accounting. Check your connection and try again.");
  }
  if (response.status === 401 && !renewed) {
    await response.body?.cancel();
    const fresh = await session(auth.token);
    if (fresh.user === auth.user) return call(path, init, true);
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as ApiError | null;
    if (response.status === 401)
      throw new Error("Otter Accounting didn't accept your Otter account. Try again.");
    throw new Error(body?.error?.message ?? `Otter Accounting answered ${response.status}.`);
  }
  if (!flushing) void flush();
  return response;
}

/** What a list is kept under: its own path. A search isn't kept: there's no end of them. */
async function read<T>(path: string): Promise<T> {
  const body = (await (await call(path, {})).json()) as T;
  const user = getOtterUser()?.id;
  if (user && !/[?&](q|cursor)=/.test(path)) local.saveList(user, path, body);
  return body;
}

async function change<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await call(path, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return (await response.json()) as T;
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
): Promise<{ at: number; data: unknown } | null> {
  const user = getOtterUser()?.id;
  return user ? local.savedList(user, PATHS[what](workspace, query)) : null;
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
  const response = await call(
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
  return (await response.json()) as ApiChanged<Proof>;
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
  const message = mailStore.getMessageDetail(from.accountId, from.messageId);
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
  const { base64 } = await getAttachmentData(from.accountId, from.messageId, part.id);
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
  const response = await call(within(workspace, `proofs/${id}/content`), {});
  return new Uint8Array(await response.arrayBuffer());
}

/** Opens a proof's file, as the app opens an attachment. */
export async function openProof(workspace: string, id: string, name: string): Promise<void> {
  await platform().userFiles.open(name, await proofBytes(workspace, id));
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
  try {
    const done = await change<ApiChanged<Entry>>("POST", within(workspace, "entries"), input);
    return { entry: done.data, batch: done.batch, waiting: false };
  } catch (error) {
    const user = getOtterUser()?.id;
    if (!(error instanceof Unreachable) || !user) throw error;
    await local.keepWaiting({ user, workspace, input, at: Date.now() });
    return { entry: null, batch: null, waiting: true };
  }
}

export async function waiting(workspace: string): Promise<local.Waiting[]> {
  const user = getOtterUser()?.id;
  return user ? (await local.waiting(user)).filter((w) => w.workspace === workspace) : [];
}

export const discardWaiting = (key: string) => local.stopWaiting(key);

let flushing = false;

/** Sends what waited, oldest first. One Accounting refuses stays, with why, for the user to see. */
export async function flush(): Promise<void> {
  const user = getOtterUser()?.id;
  if (flushing || !user) return;
  flushing = true;
  try {
    let sent = 0;
    for (const item of (await local.waiting(user)).filter((w) => !w.error)) {
      try {
        await change("POST", within(item.workspace, "entries"), item.input);
        await local.stopWaiting(item.input.key);
        sent++;
      } catch (error) {
        if (error instanceof Unreachable) break;
        await local.keepWaiting({
          ...item,
          error: error instanceof Error ? error.message : String(error),
        });
        sent++;
      }
    }
    if (sent) broadcast("otterAccounting:changed", null);
  } finally {
    flushing = false;
  }
}

/** Saves the export where the user chooses. False: they chose nowhere. */
export async function exportFile(
  workspace: string,
  query: Record<string, unknown>,
): Promise<boolean> {
  const response = await call(within(workspace, `export${search(query)}`), {});
  const name =
    /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ??
    `accounting.${query.format === "json" ? "json" : "csv"}`;
  return platform().userFiles.save(name, utf8Encode(await response.text()));
}

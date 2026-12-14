import { backendCache } from "../cache.ts";
/**
 * Microsoft Graph, for one Outlook mailbox at a time.
 *
 * Every request asks for immutable ids (`Prefer: IdType="ImmutableId"`), so a
 * message keeps its id when it moves between folders, as a Gmail message does
 * when its labels change.
 *
 * Graph limits each app to 4 requests in flight per mailbox (and 10,000 per
 * 10 minutes), answering 429 with Retry-After past them. Requests take turns
 * per mailbox like IMAP's commands do: the message the user opened first,
 * then what they just did, sync, backfill and offline downloads. Background
 * work waits out a 429; the user's own requests retry a few times, then fail.
 */

import { OUTLOOK_SIGNED_OUT_MESSAGE } from "../identity/microsoft.ts";
import { platform } from "../platform.ts";
import { raceAbort, requestTimeout, sleepAbortable, throwIfAborted } from "../pool.ts";
import { sharedMailbox } from "./account-store.ts";
import { mailboxSession } from "./session.ts";
import type { ErrorKind, Lane, Opened } from "./requests.ts";

export const GRAPH = "https://graph.microsoft.com/v1.0";
export const GRAPH_BETA = "https://graph.microsoft.com/beta";

const MAX_IN_FLIGHT = 4;
const REQUEST_TIMEOUT_MS = 90_000;
const FOREGROUND_RETRY_DELAYS_MS = [1000, 2000, 5000, 10_000];
const BACKGROUND_MAX_RETRIES = 6;
const BACKGROUND_TRANSIENT_RETRIES = 3;
const COOLDOWN_MS = 30_000;

export class GraphError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    detail: string,
  ) {
    super(
      `Microsoft Graph error: ${status}${code ? ` ${code}` : ""}${detail ? `: ${detail}` : ""}`,
    );
    this.name = "GraphError";
  }

  get throttled(): boolean {
    return this.status === 429;
  }
}

function parseError(body: string): { code: string; message: string } {
  try {
    const error = (JSON.parse(body) as { error?: { code?: string; message?: string } }).error;
    return { code: error?.code ?? "", message: error?.message?.trim() ?? "" };
  } catch {
    return { code: "", message: body.trim().slice(0, 200) };
  }
}

export function isNetworkError(err: unknown): boolean {
  if (!(err instanceof Error) || err instanceof GraphError) return false;
  return (
    err.name === "TimeoutError" ||
    err.name === "AbortError" ||
    // Expo's fetch on iOS: a body still being read when the timeout aborts it (the app slept through it).
    /fetch failed|request has been canceled|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|network/i.test(
      `${err.message} ${String((err as { cause?: unknown }).cause ?? "")}`,
    )
  );
}

export const isNotFound = (err: unknown): boolean =>
  err instanceof GraphError && (err.status === 404 || err.code === "ErrorItemNotFound");

/**
 * Graph couldn't look up a subscription's notification address to validate it: DNS on
 * Microsoft's side. The device polls and subscribes again on its next sync.
 */
export const isUnresolvedNotificationUrl = (err: unknown): boolean =>
  err instanceof GraphError && err.status === 400 && /failed to resolve domain/i.test(err.message);

/**
 * Outlook refusing this sign-in one thing (a folder it may not read), not
 * refusing the sign-in: a 403 that isn't a challenge to sign in again.
 */
export const isAccessDenied = (err: unknown): boolean =>
  err instanceof GraphError &&
  err.status === 403 &&
  !/claims|token|authenticat|consent/i.test(err.message);

export function errorKind(err: unknown): ErrorKind | null {
  if (err instanceof GraphError && (err.throttled || err.status === 503)) return "rateLimit";
  // A gateway between us and the mailbox timed out or failed (Outlook's own retries spent).
  if (err instanceof GraphError && (err.status === 502 || err.status === 504)) return "network";
  if (isNetworkError(err)) return "network";
  if (isNotFound(err)) return "notFound";
  if (err instanceof GraphError && (err.status === 401 || err.status === 403)) return "auth";
  if (String(err).includes(OUTLOOK_SIGNED_OUT_MESSAGE)) return "auth";
  return null;
}

export function describeError(err: unknown): string {
  if (err instanceof GraphError) {
    if (err.throttled) return "Outlook is limiting requests right now. Retrying shortly";
    if (err.status === 401) return OUTLOOK_SIGNED_OUT_MESSAGE;
    if (err.status === 403) {
      return "Outlook refused access to this mailbox. Sign in to it again to allow Otter";
    }
    if (err.status >= 500) return "Outlook is having trouble right now. Retrying shortly";
    return err.message.replace(/^Microsoft Graph error: /, "Outlook error ").slice(0, 240);
  }
  if (isNetworkError(err)) return "Can't reach Outlook. Retrying when the connection is back";
  const text = String(err);
  if (text.includes(OUTLOOK_SIGNED_OUT_MESSAGE)) return OUTLOOK_SIGNED_OUT_MESSAGE;
  return text.length > 240 ? `${text.slice(0, 240)}…` : text;
}

export const tier = backendCache(() => platform().asyncContext<Lane>());
const RANK = { opened: 0, user: 1, sync: 2, backfill: 3, prefetch: 4 } as const;

// Background work leaves one slot free, so what the user opens (a calendar, a message) never waits on sync.
const limitFor = (rank: number) => (rank <= RANK.user ? MAX_IN_FLIGHT : MAX_IN_FLIGHT - 1);

type Slots = { inFlight: number; waiting: { rank: number; start: () => void }[] };
const slots = backendCache(() => new Map<string, Slots>());
const cooldownUntil = backendCache(() => new Map<string, number>());

export const isCoolingDown = (accountId: string): boolean =>
  Date.now() < (cooldownUntil().get(accountId) ?? 0);

async function takeSlot(
  accountId: string,
  opened: boolean,
  signal?: AbortSignal,
  explicitLane?: Lane,
): Promise<() => void> {
  throwIfAborted(signal);
  let s = slots().get(accountId);
  if (!s) slots().set(accountId, (s = { inFlight: 0, waiting: [] }));
  const lane = explicitLane ?? tier().get();
  const rank = opened ? RANK.opened : lane ? RANK[lane] : RANK.user;
  if (!opened && lane && isCoolingDown(accountId)) {
    await sleepAbortable((cooldownUntil().get(accountId) ?? 0) - Date.now(), signal);
  }
  if (s.inFlight >= limitFor(rank) || (s.waiting[0] && s.waiting[0].rank <= rank)) {
    await new Promise<void>((resolve, reject) => {
      const entry = {
        rank,
        start: () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        },
      };
      const onAbort = () => {
        const i = s.waiting.indexOf(entry);
        if (i >= 0) s.waiting.splice(i, 1);
        reject(signal?.reason ?? new Error("The request timed out."));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      const at = s.waiting.findIndex((w) => w.rank > rank);
      if (at < 0) s.waiting.push(entry);
      else s.waiting.splice(at, 0, entry);
    });
  } else {
    s.inFlight++;
  }
  return () => {
    s.inFlight--;
    const next = s.waiting[0];
    if (next && s.inFlight < limitFor(next.rank)) {
      s.waiting.shift();
      s.inFlight++;
      next.start();
    }
  };
}

export function forgetGraph(accountId: string): void {
  slots().delete(accountId);
  cooldownUntil().delete(accountId);
}

export type GraphInit = {
  method?: string;
  /** JSON (an object), or text sent as is (a base64 MIME message: `contentType` text/plain). */
  body?: unknown;
  contentType?: string;
  prefer?: string[];
  headers?: Record<string, string>;
  /** Never repeated: a request that may have taken effect (a send). */
  onUncertain?: (cause: unknown) => Error;
  /** Check before authorization, submission and retries when the caller can be superseded. */
  assertActive?: () => void;
  opened?: Opened;
  signal?: AbortSignal;
  lane?: Lane;
};

function mailboxPath(accountId: string, path: string) {
  const mailbox = sharedMailbox(accountId);
  if (!mailbox) return path;
  const root = "/users/" + encodeURIComponent(mailbox.graphUserId ?? mailbox.email);
  return path.replace(
    /^(https:\/\/graph\.microsoft\.com\/(?:v1\.0|beta))?\/me(?=\/|\?|$)/,
    (_, base = "") => base + root,
  );
}

const IMMUTABLE_IDS = 'IdType="ImmutableId"';

export const preferHeader = (prefer: string[] = []) => [IMMUTABLE_IDS, ...prefer].join(", ");

/** `read`: what the answer's body is to its caller, read before its deadline ends. */
async function request<T>(
  accountId: string,
  path: string,
  init: GraphInit,
  read: (response: Response) => Promise<T>,
  retry = 0,
  attempt: { tokenRefreshed?: boolean; transient?: number } = {},
): Promise<T> {
  const { opened } = init;
  const login = sharedMailbox(accountId)?.sharedVia ?? accountId;
  const signal = opened?.signal ?? init.signal;
  const owner = mailboxSession(accountId);
  const check = () => {
    owner.assertActive();
    init.assertActive?.();
    throwIfAborted(signal);
  };
  check();
  const background = (init.lane ?? tier().get()) !== undefined;
  const release = await takeSlot(accountId, opened !== undefined, signal, init.lane);
  let timeout: ReturnType<typeof requestTimeout> | undefined;
  try {
    let response: Response;
    try {
      check();
      opened?.mark("queued");
      const auth = platform().microsoft;
      if (!auth) throw new Error("This app can't sign in to Outlook.");
      const token = await raceAbort(auth.getAccessToken(login), signal);
      opened?.mark("signedIn");
      check();
      const body =
        init.body === undefined
          ? undefined
          : typeof init.body === "string"
            ? init.body
            : JSON.stringify(init.body);
      timeout = requestTimeout(REQUEST_TIMEOUT_MS, signal);
      const target = mailboxPath(accountId, path);
      response = await fetch(target.startsWith("https://") ? target : `${GRAPH}${target}`, {
        method: init.method ?? "GET",
        body,
        headers: {
          ...init.headers,
          Authorization: `Bearer ${token}`,
          Prefer: preferHeader(init.prefer),
          ...(body !== undefined ? { "Content-Type": init.contentType ?? "application/json" } : {}),
        },
        signal: timeout.signal,
      });
    } catch (err) {
      release();
      if (init.onUncertain && timeout) throw init.onUncertain(err);
      check();
      const tries = attempt.transient ?? 0;
      if (background && tries < BACKGROUND_TRANSIENT_RETRIES && isNetworkError(err)) {
        await sleepAbortable(2000 * 2 ** tries, signal);
        check();
        return request(accountId, path, init, read, retry, { ...attempt, transient: tries + 1 });
      }
      throw err;
    }
    release();
    opened?.mark("answered");
    if (response.ok) {
      const result = await read(response).catch((error: unknown) => {
        if (init.onUncertain) throw init.onUncertain(error);
        throw error;
      });
      if (!init.onUncertain) {
        // A stale watch still needs its newly created subscription id for cleanup.
        owner.assertActive();
        throwIfAborted(signal);
      }
      opened?.mark("read");
      return result;
    }

    const text = await response.text().catch(() => "");
    const { code, message } = parseError(text);
    if (init.onUncertain && (response.status === 408 || response.status >= 500))
      throw init.onUncertain(new GraphError(response.status, code, message));
    check();
    if (response.status === 401 && !attempt.tokenRefreshed) {
      const auth = platform().microsoft;
      if (auth) {
        await raceAbort(auth.getAccessToken(login, { forceRefresh: true }), signal);
      }
      check();
      return request(accountId, path, init, read, retry, { ...attempt, tokenRefreshed: true });
    }
    if (!init.onUncertain && (response.status === 429 || response.status === 503)) {
      const retryAfter = parseInt(response.headers.get("Retry-After") ?? "", 10) * 1000;
      const wait = retryAfter > 0 ? retryAfter : Math.min(1000 * 2 ** retry, 32_000);
      if (response.status === 429) {
        cooldownUntil().set(accountId, Date.now() + Math.max(wait, COOLDOWN_MS));
      }
      const delay = background ? wait : FOREGROUND_RETRY_DELAYS_MS[retry];
      if (delay !== undefined && (!background || retry < BACKGROUND_MAX_RETRIES)) {
        const ms = background
          ? delay
          : Math.max(delay, retryAfter > 0 ? Math.min(retryAfter, 10_000) : 0);
        await sleepAbortable(ms, signal);
        check();
        return request(accountId, path, init, read, retry + 1, attempt);
      }
    }
    const tries = attempt.transient ?? 0;
    if (background && response.status >= 500 && tries < BACKGROUND_TRANSIENT_RETRIES) {
      await sleepAbortable(1000 * 2 ** tries, signal);
      check();
      return request(accountId, path, init, read, retry, { ...attempt, transient: tries + 1 });
    }
    throw new GraphError(response.status, code, message);
  } finally {
    timeout?.done();
  }
}

export async function graph<T = unknown>(
  accountId: string,
  path: string,
  init: GraphInit = {},
): Promise<T> {
  return request(accountId, path, init, async (response) => {
    const text = await response.text();
    return (text ? JSON.parse(text) : {}) as T;
  });
}

export async function graphBytes(
  accountId: string,
  path: string,
  init: GraphInit = {},
): Promise<Uint8Array> {
  return request(
    accountId,
    path,
    init,
    async (response) => new Uint8Array(await response.arrayBuffer()),
  );
}

export type Page<T> = {
  value?: T[];
  "@odata.nextLink"?: string;
  "@odata.deltaLink"?: string;
};

export async function graphAll<T>(accountId: string, path: string, init?: GraphInit) {
  const owner = mailboxSession(accountId);
  const items: T[] = [];
  let next: string | undefined = path;
  while (next) {
    owner.assertActive();
    const page: Page<T> = await graph<Page<T>>(accountId, next, init);
    items.push(...(page.value ?? []));
    next = page["@odata.nextLink"];
  }
  return items;
}

export type BatchRequest = {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  url: string;
  body?: unknown;
};

export type BatchResponse = { status: number; body: unknown };

const BATCH_SIZE = 20;

export async function graphBatch(
  accountId: string,
  requests: BatchRequest[],
  init: Pick<GraphInit, "opened" | "signal" | "lane"> = {},
): Promise<BatchResponse[]> {
  const signal = init.opened?.signal ?? init.signal;
  const owner = mailboxSession(accountId);
  const results: BatchResponse[] = Array.from({ length: requests.length });
  for (let start = 0; start < requests.length; start += BATCH_SIZE) {
    let pending = requests
      .slice(start, start + BATCH_SIZE)
      .map((request, i) => ({ index: start + i, request }));
    for (let round = 0; pending.length > 0; round++) {
      throwIfAborted(signal);
      owner.assertActive();
      const answer = await graph<{
        responses?: {
          id: string;
          status: number;
          headers?: Record<string, string>;
          body?: unknown;
        }[];
      }>(accountId, "/$batch", {
        method: "POST",
        opened: init.opened,
        signal: init.signal,
        lane: init.lane,
        body: {
          requests: pending.map(({ index, request }) => ({
            id: String(index),
            method: request.method,
            url: mailboxPath(accountId, request.url),
            headers: {
              Prefer: preferHeader(),
              ...(request.body !== undefined ? { "Content-Type": "application/json" } : {}),
            },
            ...(request.body !== undefined ? { body: request.body } : {}),
          })),
        },
      });
      let retryAfter = 0;
      const throttled = new Set<number>();
      for (const response of answer.responses ?? []) {
        const index = Number(response.id);
        if (response.status === 429 && round < BACKGROUND_MAX_RETRIES) {
          throttled.add(index);
          const header = response.headers?.["Retry-After"] ?? response.headers?.["retry-after"];
          retryAfter = Math.max(retryAfter, Number(header ?? 2) * 1000);
        } else {
          results[index] = { status: response.status, body: response.body ?? null };
        }
      }
      pending = pending.filter(({ index }) => throttled.has(index));
      if (pending.length > 0) {
        cooldownUntil().set(accountId, Date.now() + Math.max(retryAfter, COOLDOWN_MS));
        await sleepAbortable(retryAfter, signal);
        throwIfAborted(signal);
      }
    }
  }
  return results;
}

export function batchError(response: BatchResponse): GraphError {
  const error = (response.body as { error?: { code?: string; message?: string } } | null)?.error;
  return new GraphError(response.status, error?.code ?? "", error?.message ?? "");
}

export const ok = (response: BatchResponse | undefined): boolean =>
  !!response && response.status >= 200 && response.status < 300;

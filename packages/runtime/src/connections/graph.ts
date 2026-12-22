import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";
import { z } from "zod";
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
import { attempt, evaluate } from "../effects.ts";
import { platform } from "../platform.ts";
import { nextTurn, requestTimeout, throwIfAborted, unlessAborted } from "../pool.ts";
import { sharedMailbox } from "./account-store.ts";
import { mailboxSession } from "./session.ts";
import { CurrentLane, type ErrorKind, type Lane, type Opened } from "./requests.ts";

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

const rankOf = (opened: boolean, lane: Lane | undefined) =>
  opened ? RANK.opened : lane ? RANK[lane] : RANK.user;

function freeSlot(s: Slots) {
  s.inFlight--;
  const next = s.waiting[0];
  if (next && s.inFlight < limitFor(next.rank)) {
    s.waiting.shift();
    s.inFlight++;
    next.start();
  }
}

const takeSlot = (s: Slots, rank: number) =>
  Effect.suspend(() => {
    const mayStart = s.inFlight < limitFor(rank) && !(s.waiting[0] && s.waiting[0].rank <= rank);
    if (mayStart) {
      s.inFlight++;
      return Effect.void;
    }
    return Effect.callback<void>((resume) => {
      let granted = false;
      const start = () => {
        granted = true;
        resume(Effect.void);
      };
      const entry = { rank, start };
      const at = s.waiting.findIndex((w) => w.rank > rank);
      if (at < 0) s.waiting.push(entry);
      else s.waiting.splice(at, 0, entry);
      return Effect.sync(() => {
        const i = s.waiting.indexOf(entry);
        if (i >= 0) s.waiting.splice(i, 1);
        else if (granted) freeSlot(s);
      });
    });
  });

/** `work`, in one of the mailbox's slots once it is its turn. */
const inSlot = <A>(call: Call, work: Effect.Effect<A, Error>) =>
  Effect.gen(function* () {
    const { accountId, lane, signal } = call;
    const opened = call.init.opened !== undefined;
    let s = slots().get(accountId);
    if (!s) slots().set(accountId, (s = { inFlight: 0, waiting: [] }));
    const mailboxSlots = s;
    if (!opened && lane && isCoolingDown(accountId))
      yield* wait((cooldownUntil().get(accountId) ?? 0) - Date.now(), signal);
    return yield* Effect.uninterruptibleMask((restore) =>
      restore(unlessAborted(takeSlot(mailboxSlots, rankOf(opened, lane)), signal)).pipe(
        Effect.andThen(
          restore(Effect.andThen(nextTurn, work)).pipe(
            Effect.ensuring(Effect.sync(() => freeSlot(mailboxSlots))),
          ),
        ),
      ),
    );
  });

const wait = (ms: number, signal: AbortSignal | undefined) =>
  unlessAborted(Effect.sleep(Math.max(0, ms)), signal);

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
  retryOn429?: boolean;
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

type Call = {
  accountId: string;
  path: string;
  init: GraphInit;
  lane: Lane | undefined;
  signal: AbortSignal | undefined;
  assertWanted: Effect.Effect<void, Error>;
  assertMailboxOpen: Effect.Effect<void, Error>;
};

type Refusal = { kind: "refused"; error: GraphError; retryAfterMs: number };
type Attempt<T> = { kind: "answered"; value: T } | { kind: "unsent"; error: Error } | Refusal;
type Retries = { tokenRefreshed: boolean; throttled: number; transient: number };
type ReadBody<T> = (response: Response) => Promise<T>;

/** What may have taken effect (`onUncertain`) is seen through, never interrupted. */
const request = <T>(accountId: string, path: string, init: GraphInit, readBody: ReadBody<T>) => {
  const asking = askUntilAnswered(accountId, path, init, readBody);
  return init.onUncertain ? Effect.uninterruptible(asking) : asking;
};

const askUntilAnswered = Effect.fnUntraced(function* <T>(
  accountId: string,
  path: string,
  init: GraphInit,
  readBody: ReadBody<T>,
) {
  const signal = init.opened?.signal ?? init.signal;
  const lane = init.lane ?? (yield* CurrentLane);
  const mailbox = mailboxSession(accountId);
  const assertMailboxOpen = evaluate(() => {
    mailbox.assertActive();
    throwIfAborted(signal);
  });
  const assertWanted = evaluate(() => {
    mailbox.assertActive();
    init.assertActive?.();
    throwIfAborted(signal);
  });
  const call: Call = { accountId, path, init, lane, signal, assertWanted, assertMailboxOpen };
  const retries: Retries = { tokenRefreshed: false, throttled: 0, transient: 0 };
  for (;;) {
    yield* assertWanted;
    const tried = yield* tryCall(call, readBody);
    if (tried.kind === "answered") return tried.value;
    yield* assertWanted;
    const readyToRetry =
      tried.kind === "refused"
        ? yield* recoverFromRefusal(call, tried, retries)
        : isNetworkError(tried.error) && (yield* waitOutTransient(call, 2000, retries));
    if (!readyToRetry) return yield* Effect.fail(tried.error);
  }
});

/** The deadline covers sending and reading the answer: `started` once it runs. */
type Deadline = { started?: ReturnType<typeof requestTimeout> };

const tryCall = <T>(call: Call, readBody: ReadBody<T>): Effect.Effect<Attempt<T>, Error> =>
  Effect.acquireUseRelease(
    Effect.sync((): Deadline => ({})),
    (deadline) => exchange(call, readBody, deadline),
    ({ started }, exit) =>
      Effect.sync(() => (Exit.isSuccess(exit) ? started?.done() : started?.abort())),
  );

const exchange = Effect.fnUntraced(function* <T>(
  call: Call,
  readBody: ReadBody<T>,
  deadline: Deadline,
) {
  const { opened, onUncertain } = call.init;
  const submit = Effect.gen(function* () {
    const token = yield* signIn(call);
    opened?.mark("signedIn");
    yield* call.assertWanted;
    const body = yield* evaluate(() => requestBody(call.init));
    const timeout = requestTimeout(REQUEST_TIMEOUT_MS, call.signal);
    deadline.started = timeout;
    return yield* attempt(() => send(call, token, body, timeout.signal));
  });
  let turnCame = false;
  const sent = yield* Effect.result(
    inSlot(
      call,
      Effect.suspend(() => {
        turnCame = true;
        return submit;
      }),
    ),
  );
  if (Result.isFailure(sent)) {
    const error = sent.failure;
    if (!turnCame) return yield* Effect.fail(error);
    const mayHaveTakenEffect = onUncertain && deadline.started;
    if (mayHaveTakenEffect) return yield* Effect.fail(onUncertain(error));
    return { kind: "unsent", error } as const;
  }
  const response = sent.success;
  opened?.mark("answered");
  if (!response.ok) return yield* readRefusal(response, onUncertain);
  return { kind: "answered", value: yield* readAnswer(call, response, readBody) } as const;
});

function microsoftLogin(accountId: string) {
  const auth = platform().microsoft;
  if (!auth) throw new Error("This app can't sign in to Outlook.");
  return { auth, login: sharedMailbox(accountId)?.sharedVia ?? accountId };
}

const signIn = ({ accountId, init: { opened }, signal, assertWanted }: Call) =>
  assertWanted.pipe(
    Effect.andThen(evaluate(() => microsoftLogin(accountId))),
    Effect.flatMap(({ auth, login }) => {
      opened?.mark("queued");
      return unlessAborted(
        attempt(() => auth.getAccessToken(login)),
        signal,
      );
    }),
  );

const requestBody = ({ body }: GraphInit) =>
  body === undefined || typeof body === "string" ? body : JSON.stringify(body);

function send(call: Call, token: string, body: string | undefined, signal: AbortSignal) {
  const { method = "GET", headers, prefer, contentType = "application/json" } = call.init;
  const target = mailboxPath(call.accountId, call.path);
  return fetch(target.startsWith("https://") ? target : `${GRAPH}${target}`, {
    method,
    body,
    headers: {
      ...headers,
      Authorization: `Bearer ${token}`,
      Prefer: preferHeader(prefer),
      ...(body !== undefined ? { "Content-Type": contentType } : {}),
    },
    signal,
  });
}

const readAnswer = Effect.fnUntraced(function* <T>(
  call: Call,
  response: Response,
  readBody: ReadBody<T>,
) {
  const { opened, onUncertain } = call.init;
  const value = yield* attempt(() => readBody(response)).pipe(
    Effect.mapError((error) => (onUncertain ? onUncertain(error) : error)),
  );
  const mustReachCaller = onUncertain !== undefined;
  if (!mustReachCaller) yield* call.assertMailboxOpen;
  opened?.mark("read");
  return value;
});

const readRefusal = Effect.fnUntraced(function* (
  response: Response,
  onUncertain: GraphInit["onUncertain"],
) {
  const { status, headers } = response;
  const text = yield* attempt(() => response.text()).pipe(Effect.orElseSucceed(() => ""));
  const { code, message } = parseError(text);
  const error = new GraphError(status, code, message);
  const mayHaveTakenEffect = status === 408 || status >= 500;
  if (onUncertain && mayHaveTakenEffect) return yield* Effect.fail(onUncertain(error));
  const retryAfterMs = (parseInt(headers.get("Retry-After") ?? "", 10) || 0) * 1000;
  return { kind: "refused", error, retryAfterMs } satisfies Refusal;
});

const waitOutTransient = Effect.fnUntraced(function* (
  call: Call,
  firstDelayMs: number,
  retries: Retries,
) {
  if (!call.lane || retries.transient >= BACKGROUND_TRANSIENT_RETRIES) return false;
  yield* wait(firstDelayMs * 2 ** retries.transient, call.signal);
  retries.transient++;
  return true;
});

const recoverFromRefusal = Effect.fnUntraced(function* (
  call: Call,
  refusal: Refusal,
  retries: Retries,
) {
  const { status } = refusal.error;
  if (status === 401 && !retries.tokenRefreshed) {
    const { auth, login } = yield* evaluate(() => microsoftLogin(call.accountId));
    yield* unlessAborted(
      attempt(() => auth.getAccessToken(login, { forceRefresh: true })),
      call.signal,
    );
    retries.tokenRefreshed = true;
    return true;
  }
  const isThrottled = status === 429 || status === 503;
  if (isThrottled && (yield* waitOutThrottle(call, refusal, retries))) return true;
  return status >= 500 && (yield* waitOutTransient(call, 1000, retries));
});

const waitOutThrottle = Effect.fnUntraced(function* (
  call: Call,
  { error, retryAfterMs }: Refusal,
  retries: Retries,
) {
  if (call.init.onUncertain && !(error.throttled && call.init.retryOn429)) return false;
  const backoffMs =
    retryAfterMs > 0 ? retryAfterMs : Math.min(1000 * 2 ** retries.throttled, 32_000);
  if (error.throttled)
    cooldownUntil().set(call.accountId, Date.now() + Math.max(backoffMs, COOLDOWN_MS));
  const maxRetries = call.lane ? BACKGROUND_MAX_RETRIES : FOREGROUND_RETRY_DELAYS_MS.length;
  if (retries.throttled >= maxRetries) return false;
  const waitMs = call.lane
    ? backoffMs
    : Math.max(FOREGROUND_RETRY_DELAYS_MS[retries.throttled]!, Math.min(retryAfterMs, 10_000));
  yield* wait(waitMs, call.signal);
  retries.throttled++;
  return true;
});

const readJson = async (response: Response): Promise<unknown> => {
  const text = await response.text();
  return text ? JSON.parse(text) : {};
};

/** Graph's answer, read by `answer`. */
export const askGraph = <A>(
  answer: z.ZodType<A>,
  accountId: string,
  path: string,
  init: GraphInit = {},
): Effect.Effect<A, Error> =>
  request(accountId, path, init, readJson).pipe(
    Effect.flatMap((value) => {
      const read = answer.safeParse(value);
      return read.success
        ? Effect.succeed(read.data)
        : Effect.fail(
            new Error("Outlook answered in a way Otter doesn't understand.", {
              cause: read.error,
            }),
          );
    }),
  );

/** A request whose answer says nothing the caller needs. */
export const tellGraph = (accountId: string, path: string, init: GraphInit = {}) =>
  Effect.asVoid(request(accountId, path, init, readJson));

export const askGraphBytes = (accountId: string, path: string, init: GraphInit = {}) =>
  request(accountId, path, init, async (response) => new Uint8Array(await response.arrayBuffer()));

/** Runs what a Promise caller asked for in the lane `tier` put it in. */
export const inCallersLane = <A>(work: Effect.Effect<A, Error>) =>
  Effect.runPromise(Effect.provideService(work, CurrentLane, tier().get()));

export async function graph<T = unknown>(
  accountId: string,
  path: string,
  init: GraphInit = {},
): Promise<T> {
  return inCallersLane(request(accountId, path, init, readJson)) as Promise<T>;
}

export const graphBytes = (accountId: string, path: string, init: GraphInit = {}) =>
  inCallersLane(askGraphBytes(accountId, path, init));

export type Page<T> = {
  value?: T[];
  "@odata.nextLink"?: string;
  "@odata.deltaLink"?: string;
};

export const pageOf = <A>(item: z.ZodType<A>) =>
  z.object({ value: z.array(item).optional(), "@odata.nextLink": z.string().optional() });

/** Every item of a listing, page after page. */
export const askGraphAll = Effect.fnUntraced(function* <A>(
  item: z.ZodType<A>,
  accountId: string,
  path: string,
  init?: GraphInit,
): Effect.fn.Return<A[], Error> {
  const owner = mailboxSession(accountId);
  const items: A[] = [];
  let next: string | undefined = path;
  while (next) {
    yield* evaluate(owner.assertActive);
    const page: z.infer<ReturnType<typeof pageOf<A>>> = yield* askGraph(
      pageOf(item),
      accountId,
      next,
      init,
    );
    items.push(...(page.value ?? []));
    next = page["@odata.nextLink"];
  }
  return items;
});

export type BatchRequest = {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  url: string;
  body?: unknown;
};

export type BatchResponse = { status: number; body: unknown };

const BATCH_SIZE = 20;

const batchAnswer = z.object({
  responses: z
    .array(
      z.object({
        id: z.string(),
        status: z.number(),
        headers: z.record(z.string(), z.unknown()).nullish(),
        body: z.unknown().optional(),
      }),
    )
    .optional(),
});

const batchItem = (accountId: string, index: number, { method, url, body }: BatchRequest) => ({
  id: String(index),
  method,
  url: mailboxPath(accountId, url),
  headers: {
    Prefer: preferHeader(),
    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
  },
  ...(body !== undefined ? { body } : {}),
});

/** Many small requests in few: each one's answer, in order, refused ones too. */
export const graphBatch = Effect.fnUntraced(function* (
  accountId: string,
  requests: BatchRequest[],
  init: Pick<GraphInit, "opened" | "signal" | "lane"> = {},
): Effect.fn.Return<BatchResponse[], Error> {
  const signal = init.opened?.signal ?? init.signal;
  const owner = mailboxSession(accountId);
  const assertWanted = evaluate(() => {
    throwIfAborted(signal);
    owner.assertActive();
  });
  const results: BatchResponse[] = Array.from({ length: requests.length });
  for (let start = 0; start < requests.length; start += BATCH_SIZE) {
    let pending = requests
      .slice(start, start + BATCH_SIZE)
      .map((request, i) => ({ index: start + i, request }));
    for (let round = 0; pending.length > 0; round++) {
      yield* assertWanted;
      const answer = yield* askGraph(batchAnswer, accountId, "/$batch", {
        ...init,
        method: "POST",
        body: { requests: pending.map((p) => batchItem(accountId, p.index, p.request)) },
      });
      let retryAfter = 0;
      const throttled = new Set<number>();
      for (const { id, status, headers, body } of answer.responses ?? []) {
        const index = Number(id);
        if (status === 429 && round < BACKGROUND_MAX_RETRIES) {
          throttled.add(index);
          const seconds = Number(headers?.["Retry-After"] ?? headers?.["retry-after"] ?? 2);
          retryAfter = Math.max(retryAfter, (seconds || 0) * 1000);
        } else {
          results[index] = { status, body: body ?? null };
        }
      }
      pending = pending.filter(({ index }) => throttled.has(index));
      if (pending.length > 0) {
        cooldownUntil().set(accountId, Date.now() + Math.max(retryAfter, COOLDOWN_MS));
        yield* wait(retryAfter, signal);
        yield* evaluate(() => throwIfAborted(signal));
      }
    }
  }
  return results;
});

const refusal = z.object({
  error: z.object({ code: z.string().nullish(), message: z.string().nullish() }),
});

export function batchError(response: BatchResponse): GraphError {
  const error = refusal.safeParse(response.body).data?.error;
  return new GraphError(response.status, error?.code ?? "", error?.message ?? "");
}

export const ok = (response: BatchResponse | undefined): boolean =>
  !!response && response.status >= 200 && response.status < 300;

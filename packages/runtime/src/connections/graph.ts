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

import { recordKey } from "@otter/contracts/formats";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import {
  ProviderRateLimited,
  providerRefusal,
  retryAt,
  type ProviderFailure,
} from "./provider-failure.ts";
import { backendCache } from "../cache.ts";
import { OUTLOOK_SIGNED_OUT_MESSAGE } from "../identity/microsoft.ts";
import { attempt, evaluate } from "../effects.ts";
import { platform } from "../platform.ts";
import { nextTurn } from "../pool.ts";
import { sharedMailbox } from "./account-store.ts";
import { mailboxSession } from "./session.ts";
import { CurrentLane, requestSlots, type ErrorKind, type Lane, type Opened } from "./requests.ts";

export const GRAPH = "https://graph.microsoft.com/v1.0";
export const GRAPH_BETA = "https://graph.microsoft.com/beta";

const MAX_IN_FLIGHT = 4;
const REQUEST_TIMEOUT_MS = 90_000;
const FOREGROUND_RETRY_DELAYS_MS = [1000, 2000, 5000, 10_000];
const BACKGROUND_MAX_RETRIES = 6;
const BACKGROUND_TRANSIENT_RETRIES = 3;
const COOLDOWN_MS = 30_000;

export class GraphError extends Error {
  readonly _tag = "GraphError";
  readonly reason: ProviderFailure;

  constructor(
    readonly status: number,
    readonly code: string,
    detail: string,
    retryAt: number | null = null,
  ) {
    super(
      `Microsoft Graph error: ${status}${code ? ` ${code}` : ""}${detail ? `: ${detail}` : ""}`,
    );
    this.name = "GraphError";
    this.reason =
      status === 503
        ? new ProviderRateLimited({ status, code, message: this.message, retryAt })
        : providerRefusal(status, this.message, retryAt, code);
  }

  get throttled(): boolean {
    return this.status === 429;
  }
}

function parseError(body: string): { code: string; message: string } {
  try {
    const error = readRefusalBody(JSON.parse(body)).error;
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
      `${err.message} ${String(err.cause ?? "")}`,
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
  if (err instanceof GraphError && err.reason._tag === "ProviderRateLimited") return "rateLimit";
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

const slots = backendCache(() => new Map<string, ReturnType<typeof requestSlots>>());
const cooldownUntil = backendCache(() => new Map<string, number>());

export const isCoolingDown = (accountId: string): boolean =>
  Date.now() < (cooldownUntil().get(accountId) ?? 0);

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
  const lane = init.lane ?? (yield* CurrentLane);
  const mailbox = mailboxSession(accountId);
  const assertMailboxOpen = evaluate(mailbox.assertActive);
  const assertWanted = evaluate(() => {
    mailbox.assertActive();
    init.assertActive?.();
  });
  const call: Call = { accountId, path, init, lane, assertWanted, assertMailboxOpen };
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

const tryCall = Effect.fnUntraced(function* <T>(
  call: Call,
  readBody: ReadBody<T>,
): Effect.fn.Return<Attempt<T>, Error> {
  const {
    accountId,
    lane,
    init: { opened },
  } = call;
  let pool = slots().get(accountId);
  if (!pool) slots().set(accountId, (pool = requestSlots(MAX_IN_FLIGHT, 1)));
  if (!opened && lane && isCoolingDown(accountId))
    yield* Effect.sleep(Math.max(0, (cooldownUntil().get(accountId) ?? 0) - Date.now()));
  const mailbox = pool;
  // Release at the headers, even though the deadline continues through the body.
  let held = true;
  const release = () => {
    if (held) {
      held = false;
      mailbox.release();
    }
  };
  return yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      yield* restore(mailbox.take(opened, lane));
      return yield* restore(exchange(call, readBody, release)).pipe(
        Effect.ensuring(Effect.sync(release)),
      );
    }),
  );
});

const exchange = Effect.fnUntraced(function* <T>(
  call: Call,
  readBody: ReadBody<T>,
  release: () => void,
): Effect.fn.Return<Attempt<T>, Error> {
  const { opened, onUncertain } = call.init;
  yield* nextTurn;
  const ready = yield* Effect.result(prepare(call));
  if (Result.isFailure(ready)) return { kind: "unsent", error: ready.failure };
  const { token, body } = ready.success;
  let response: Response | undefined;
  const sent = yield* Effect.result(
    attempt(async (signal): Promise<Attempt<T>> => {
      response = await send(call, token, body, signal);
      if (signal.aborted) throw signal.reason;
      release();
      opened?.mark("answered");
      if (!response.ok) return readRefusal(response, await response.text().catch(() => ""));
      return { kind: "answered", value: await readBody(response) };
    }).pipe(
      Effect.timeoutOrElse({
        duration: REQUEST_TIMEOUT_MS,
        orElse: () =>
          response && !response.ok
            ? Effect.succeed(readRefusal(response, ""))
            : Effect.fail(new DOMException("The request timed out.", "TimeoutError")),
      }),
    ),
  );
  if (Result.isFailure(sent)) {
    if (onUncertain) return yield* Effect.fail(onUncertain(sent.failure));
    if (response) return yield* Effect.fail(sent.failure);
    return { kind: "unsent", error: sent.failure };
  }
  const answer = sent.success;
  if (answer.kind === "refused") {
    const { status } = answer.error;
    if (onUncertain && (status === 408 || status >= 500))
      return yield* Effect.fail(onUncertain(answer.error));
    return answer;
  }
  if (!onUncertain) yield* call.assertMailboxOpen;
  opened?.mark("read");
  return answer;
});

function microsoftLogin(accountId: string) {
  const auth = platform().microsoft;
  if (!auth) throw new Error("This app can't sign in to Outlook.");
  return { auth, login: sharedMailbox(accountId)?.sharedVia ?? accountId };
}

const prepare = Effect.fnUntraced(function* ({ accountId, init, assertWanted }: Call) {
  yield* assertWanted;
  const { auth, login } = yield* evaluate(() => microsoftLogin(accountId));
  init.opened?.mark("queued");
  const token = yield* attempt(() => auth.getAccessToken(login));
  init.opened?.mark("signedIn");
  yield* assertWanted;
  const body = yield* evaluate(() => requestBody(init));
  return { token, body };
});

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

function readRefusal(response: Response, text: string): Refusal {
  const { status, headers } = response;
  const { code, message } = parseError(text);
  const error = new GraphError(status, code, message, retryAt(headers.get("Retry-After")));
  const retryAfterMs = (parseInt(headers.get("Retry-After") ?? "", 10) || 0) * 1000;
  return { kind: "refused", error, retryAfterMs };
}

const waitOutTransient = Effect.fnUntraced(function* (
  call: Call,
  firstDelayMs: number,
  retries: Retries,
) {
  if (!call.lane || retries.transient >= BACKGROUND_TRANSIENT_RETRIES) return false;
  yield* Effect.sleep(firstDelayMs * 2 ** retries.transient);
  retries.transient++;
  return true;
});

const recoverFromRefusal = Effect.fnUntraced(function* (
  call: Call,
  refusal: Refusal,
  retries: Retries,
) {
  const { status, reason } = refusal.error;
  if (reason._tag === "ProviderSignedOut" && !retries.tokenRefreshed) {
    const { auth, login } = yield* evaluate(() => microsoftLogin(call.accountId));
    yield* attempt(() => auth.getAccessToken(login, { forceRefresh: true }));
    retries.tokenRefreshed = true;
    return true;
  }
  if (reason._tag === "ProviderRateLimited" && (yield* waitOutThrottle(call, refusal, retries)))
    return true;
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
  yield* Effect.sleep(waitMs);
  retries.throttled++;
  return true;
});

const readJson = async (response: Response): Promise<unknown> => {
  const text = await response.text();
  return text ? JSON.parse(text) : {};
};

/** Graph's answer, read by `answer`. */
export const askGraph = <A>(
  answer: S.ConstraintDecoder<A>,
  accountId: string,
  path: string,
  init: GraphInit = {},
): Effect.Effect<A, Error | GraphError> =>
  request(accountId, path, init, readJson).pipe(
    Effect.flatMap((value) =>
      S.decodeUnknownEffect(answer)(value).pipe(
        Effect.mapError(
          (cause) => new Error("Outlook answered in a way Otter doesn't understand.", { cause }),
        ),
      ),
    ),
  );

/** A request whose answer says nothing the caller needs. */
export const tellGraph = (
  accountId: string,
  path: string,
  init: GraphInit = {},
): Effect.Effect<void, Error | GraphError> =>
  Effect.asVoid(request(accountId, path, init, readJson));

export const askGraphBytes = (
  accountId: string,
  path: string,
  init: GraphInit = {},
): Effect.Effect<Uint8Array, Error | GraphError> =>
  request(accountId, path, init, async (response) => new Uint8Array(await response.arrayBuffer()));

export type Page<T> = {
  value?: T[];
  "@odata.nextLink"?: string;
  "@odata.deltaLink"?: string;
};

export const pageOf = <A>(item: S.ConstraintDecoder<A>) =>
  S.Struct({
    value: S.optional(S.mutable(S.Array(item))),
    "@odata.nextLink": S.optional(S.String),
  });

/** Every item of a listing, page after page. */
export const askGraphAll = Effect.fnUntraced(function* <A>(
  item: S.ConstraintDecoder<A>,
  accountId: string,
  path: string,
  init?: GraphInit,
): Effect.fn.Return<A[], Error> {
  const owner = mailboxSession(accountId);
  const items: A[] = [];
  const pageSchema = pageOf(item);
  let next: string | undefined = path;
  while (next) {
    yield* evaluate(owner.assertActive);
    const page: Page<A> = yield* askGraph(pageSchema, accountId, next, init);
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

const batchAnswer = S.Struct({
  responses: S.optional(
    S.mutable(
      S.Array(
        S.Struct({
          id: S.String,
          status: S.Finite,
          headers: S.optional(S.NullOr(S.Record(recordKey, S.Unknown))),
          body: S.optional(S.Unknown),
        }),
      ),
    ),
  ),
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
  init: Pick<GraphInit, "opened" | "lane"> = {},
): Effect.fn.Return<BatchResponse[], Error> {
  const owner = mailboxSession(accountId);
  const assertWanted = evaluate(owner.assertActive);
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
        yield* Effect.sleep(retryAfter);
      }
    }
  }
  return results;
});

const refusal = S.Struct({
  error: S.optional(
    S.NullOr(
      S.Struct({ code: S.optional(S.NullOr(S.String)), message: S.optional(S.NullOr(S.String)) }),
    ),
  ),
});
const readBatchRefusal = S.decodeUnknownOption(refusal);

const readRefusalBody = S.decodeUnknownSync(refusal);

export function batchError(response: BatchResponse): GraphError {
  const error = Option.getOrUndefined(readBatchRefusal(response.body))?.error;
  return new GraphError(response.status, error?.code ?? "", error?.message ?? "");
}

export const ok = (response: BatchResponse | undefined): boolean =>
  !!response && response.status >= 200 && response.status < 300;

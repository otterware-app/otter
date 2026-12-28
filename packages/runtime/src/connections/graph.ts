import * as Clock from "effect/Clock";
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

import {
  isProviderFailure,
  isNotFound,
  ProviderSignedOut,
  OperationFailed,
  SendUncertain,
  CalendarWriteUncertain,
} from "@otter/contracts/failures";
import { isSyncCancelled, CurrentLane, requestSlots, type Lane, type Opened } from "./requests.ts";
import {
  providerFailure,
  ProviderRateLimited,
  providerRefusal,
  retryAt,
  type ProviderFailure,
} from "./provider-failure.ts";

import { recordKey } from "@otter/contracts/formats";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { backendState } from "../scope.ts";
import { OUTLOOK_SIGNED_OUT_MESSAGE } from "../identity/microsoft.ts";
import {
  HttpBody,
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
  type HttpMethod,
} from "effect/http";
import { evaluate } from "../effects.ts";
import { httpClient, httpCause } from "../http.ts";
import { Microsoft } from "../services.ts";
import { nextTurn } from "../pool.ts";
import { sharedMailbox } from "./account-store.ts";
import { mailboxSession } from "./session.ts";

export { isNotFound };

export const GRAPH = "https://graph.microsoft.com/v1.0";
export const GRAPH_BETA = "https://graph.microsoft.com/beta";

const MAX_IN_FLIGHT = 4;
const REQUEST_TIMEOUT_MS = 90_000;
const FOREGROUND_RETRY_DELAYS_MS = [1000, 2000, 5000, 10_000];
const BACKGROUND_MAX_RETRIES = 6;
const BACKGROUND_TRANSIENT_RETRIES = 3;
const COOLDOWN_MS = 30_000;

export function graphFailure(
  status: number,
  code: string,
  detail: string,
  retryAt: number | null = null,
): ProviderFailure {
  const message = `Microsoft Graph error: ${status}${code ? ` ${code}` : ""}${detail ? `: ${detail}` : ""}`;
  if (status === 503) return new ProviderRateLimited({ status, code, message, retryAt });
  if (status === 403 && /claims|token|authenticat|consent/i.test(message))
    return new ProviderSignedOut({ status, code, message });
  return providerRefusal(status, message, retryAt, code);
}

function parseError(body: string): { code: string; message: string } {
  const decoded = readRefusalBody(body);
  if (Option.isNone(decoded)) return { code: "", message: body.trim().slice(0, 200) };
  const error = decoded.value.error;
  return { code: error?.code ?? "", message: error?.message?.trim() ?? "" };
}

export function graphRequestFailure(error: Error) {
  if (
    S.is(SendUncertain)(error) ||
    S.is(CalendarWriteUncertain)(error) ||
    S.is(OperationFailed)(error) ||
    isSyncCancelled(error)
  )
    return error;
  if (error.message.includes(OUTLOOK_SIGNED_OUT_MESSAGE))
    return new ProviderSignedOut({ message: error.message });
  return providerFailure(error);
}

/**
 * Graph couldn't look up a subscription's notification address to validate it: DNS on
 * Microsoft's side. The device polls and subscribes again on its next sync.
 */
export const isUnresolvedNotificationUrl = (err: unknown): boolean =>
  isProviderFailure(err) && err.status === 400 && /failed to resolve domain/i.test(err.message);

/**
 * Outlook refusing this sign-in one thing (a folder it may not read), not
 * refusing the sign-in: a 403 that isn't a challenge to sign in again.
 */
export const isAccessDenied = (err: unknown): boolean =>
  isProviderFailure(err) &&
  err.status === 403 &&
  !/claims|token|authenticat|consent/i.test(err.message);

const slots = backendState(() => new Map<string, ReturnType<typeof requestSlots>>());
const cooldownUntil = backendState(() => new Map<string, number>());

export const isCoolingDown = (accountId: string, now: number): boolean =>
  now < (cooldownUntil.current().get(accountId) ?? 0);

export function forgetGraph(accountId: string): void {
  slots.current().delete(accountId);
  cooldownUntil.current().delete(accountId);
}

export type GraphInit = {
  method?: HttpMethod.HttpMethod;
  /** JSON (an object), or text sent as is (a base64 MIME message: `contentType` text/plain). */
  body?: unknown;
  contentType?: string;
  prefer?: string[];
  headers?: Record<string, string>;
  /** Never repeated: a request that may have taken effect (a send). */
  onUncertain?: (cause: unknown) => SendUncertain | CalendarWriteUncertain;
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

type Refusal = { kind: "refused"; error: ProviderFailure; retryAfterMs: number };
type Attempt<T> = { kind: "answered"; value: T } | { kind: "unsent"; error: Error } | Refusal;
type Retries = { tokenRefreshed: boolean; throttled: number; transient: number };
type Response = HttpClientResponse.HttpClientResponse;
type ReadBody<T> = (response: Response) => Effect.Effect<T, Error>;

const graphClient = Effect.map(httpClient, (client) =>
  client.pipe(
    HttpClient.mapRequest((request) =>
      request.url.startsWith("https://") ? request : HttpClientRequest.prependUrl(request, GRAPH),
    ),
    HttpClient.withScope,
  ),
);

/** What may have taken effect (`onUncertain`) is seen through, never interrupted. */
const request = <T>(accountId: string, path: string, init: GraphInit, readBody: ReadBody<T>) => {
  const asking = askUntilAnswered(accountId, path, init, readBody).pipe(
    Effect.mapError(graphRequestFailure),
  );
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
        : ["ProviderTimedOut", "ProviderOffline"].includes(graphRequestFailure(tried.error)._tag) &&
          (yield* waitOutTransient(call, 2000, retries));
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
  let pool = (yield* slots).get(accountId);
  if (!pool) (yield* slots).set(accountId, (pool = requestSlots(MAX_IN_FLIGHT, 1)));
  if (!opened && lane) {
    const delay = ((yield* cooldownUntil).get(accountId) ?? 0) - (yield* Clock.currentTimeMillis);
    if (delay > 0) yield* Effect.sleep(delay);
  }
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
  const client = yield* graphClient;
  let refusal: { response: Response; at: number } | undefined;
  let answered = false;
  const sent = yield* Effect.result(
    Effect.gen(function* (): Effect.fn.Return<Attempt<T>, Error, Scope.Scope> {
      const response = yield* client.execute(ready.success).pipe(Effect.mapError(httpCause));
      answered = true;
      release();
      opened?.mark("answered");
      if (response.status < 200 || response.status >= 300) {
        refusal = { response, at: yield* Clock.currentTimeMillis };
        return readRefusal(refusal, yield* response.text.pipe(Effect.orElseSucceed(() => "")));
      }
      return { kind: "answered", value: yield* readBody(response) };
    }).pipe(
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: REQUEST_TIMEOUT_MS,
        orElse: () =>
          refusal
            ? Effect.succeed(readRefusal(refusal, ""))
            : Effect.fail(new DOMException("The request timed out.", "TimeoutError")),
      }),
    ),
  );
  if (Result.isFailure(sent)) {
    if (onUncertain) return yield* Effect.fail(onUncertain(sent.failure));
    if (answered) return yield* Effect.fail(sent.failure);
    return { kind: "unsent", error: sent.failure };
  }
  const answer = sent.success;
  if (answer.kind === "refused") {
    const { status = 0 } = answer.error;
    if (onUncertain && (status === 408 || status >= 500))
      return yield* Effect.fail(onUncertain(answer.error));
    return answer;
  }
  if (!onUncertain) yield* call.assertMailboxOpen;
  opened?.mark("read");
  return answer;
});

const microsoftLogin = Effect.fnUntraced(function* (accountId: string) {
  const auth = yield* Microsoft;
  if (!auth) return yield* new ProviderSignedOut({ message: "This app can't sign in to Outlook." });
  return { auth, login: sharedMailbox(accountId)?.sharedVia ?? accountId };
});

const prepare = Effect.fnUntraced(function* ({ accountId, path, init, assertWanted }: Call) {
  yield* assertWanted;
  const { auth, login } = yield* microsoftLogin(accountId);
  init.opened?.mark("queued");
  const token = yield* auth.getAccessToken(login);
  init.opened?.mark("signedIn");
  yield* assertWanted;
  const { method = "GET", headers, prefer, contentType = "application/json" } = init;
  const body = typeof init.body === "string" ? init.body : JSON.stringify(init.body);
  return HttpClientRequest.make(method)(mailboxPath(accountId, path), {
    body: body === undefined ? undefined : HttpBody.raw(body, { contentType }),
    headers: { ...headers, Prefer: preferHeader(prefer) },
  }).pipe(HttpClientRequest.bearerToken(token));
});

function readRefusal({ response, at }: { response: Response; at: number }, text: string): Refusal {
  const { status, headers } = response;
  const { code, message } = parseError(text);
  const deadline = retryAt(headers["retry-after"] ?? null, at);
  const error = graphFailure(status, code, message, deadline);
  const retryAfterMs = deadline === null ? 0 : Math.max(0, deadline - at);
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
  const { status = 0, _tag } = refusal.error;
  if (_tag === "ProviderSignedOut" && status === 401 && !retries.tokenRefreshed) {
    const { auth, login } = yield* microsoftLogin(call.accountId);
    yield* auth.getAccessToken(login, { forceRefresh: true });
    retries.tokenRefreshed = true;
    return true;
  }
  if (_tag === "ProviderRateLimited" && (yield* waitOutThrottle(call, refusal, retries)))
    return true;
  return status >= 500 && (yield* waitOutTransient(call, 1000, retries));
});

const waitOutThrottle = Effect.fnUntraced(function* (
  call: Call,
  { error, retryAfterMs }: Refusal,
  retries: Retries,
) {
  if (call.init.onUncertain && !(error.status === 429 && call.init.retryOn429)) return false;
  const backoffMs =
    retryAfterMs > 0 ? retryAfterMs : Math.min(1000 * 2 ** retries.throttled, 32_000);
  if (error.status === 429)
    (yield* cooldownUntil).set(
      call.accountId,
      (yield* Clock.currentTimeMillis) + Math.max(backoffMs, COOLDOWN_MS),
    );
  const maxRetries = call.lane ? BACKGROUND_MAX_RETRIES : FOREGROUND_RETRY_DELAYS_MS.length;
  if (retries.throttled >= maxRetries) return false;
  const waitMs = call.lane
    ? backoffMs
    : Math.max(FOREGROUND_RETRY_DELAYS_MS[retries.throttled]!, Math.min(retryAfterMs, 10_000));
  yield* Effect.sleep(waitMs);
  retries.throttled++;
  return true;
});

const readJson = (response: Response) =>
  response.json.pipe(
    Effect.map((value) => value ?? {}),
    Effect.mapError(httpCause),
  );

/** Graph's answer, read by `answer`. */
export const askGraph = <A>(
  answer: S.ConstraintDecoder<A>,
  accountId: string,
  path: string,
  init: GraphInit = {},
) =>
  request(accountId, path, init, readJson).pipe(
    Effect.flatMap((value) =>
      S.decodeUnknownEffect(answer)(value).pipe(
        Effect.mapError(
          () =>
            new OperationFailed({
              message: "Outlook answered in a way Otter doesn't understand.",
              reason: "unreadable_answer",
            }),
        ),
      ),
    ),
  );

/** A request whose answer says nothing the caller needs. */
export const tellGraph = (accountId: string, path: string, init: GraphInit = {}) =>
  Effect.asVoid(request(accountId, path, init, readJson));

export const askGraphBytes = (accountId: string, path: string, init: GraphInit = {}) =>
  request(accountId, path, init, (response) =>
    response.arrayBuffer.pipe(
      Effect.map((bytes) => new Uint8Array(bytes)),
      Effect.mapError(httpCause),
    ),
  );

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
      const now = yield* Clock.currentTimeMillis;
      let retryAfter = 0;
      const throttled = new Set<number>();
      for (const { id, status, headers, body } of answer.responses ?? []) {
        const index = Number(id);
        if (status === 429 && round < BACKGROUND_MAX_RETRIES) {
          throttled.add(index);
          const header = headers?.["Retry-After"] ?? headers?.["retry-after"];
          const deadline = retryAt(
            typeof header === "string" || typeof header === "number" ? String(header) : null,
            now,
          );
          retryAfter = Math.max(retryAfter, deadline === null ? 2_000 : deadline - now);
        } else {
          results[index] = { status, body: body ?? null };
        }
      }
      pending = pending.filter(({ index }) => throttled.has(index));
      if (pending.length > 0) {
        (yield* cooldownUntil).set(accountId, now + Math.max(retryAfter, COOLDOWN_MS));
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

const readRefusalBody = S.decodeUnknownOption(S.fromJsonString(refusal));

export function batchError(response: BatchResponse): ProviderFailure {
  const error = Option.getOrUndefined(readBatchRefusal(response.body))?.error;
  return graphFailure(response.status, error?.code ?? "", error?.message ?? "");
}

export const ok = (response: BatchResponse | undefined): boolean =>
  !!response && response.status >= 200 && response.status < 300;

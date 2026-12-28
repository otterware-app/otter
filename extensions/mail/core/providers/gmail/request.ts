import * as Clock from "effect/Clock";
import {
  HttpBody,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  type HttpMethod,
} from "effect/http";
import * as Option from "effect/Option";
import { httpClient, httpCause } from "@otter/runtime/http";
import { Google } from "@otter/runtime/services";
import {
  isProviderFailure,
  OperationFailed,
  ProviderSignedOut,
  type ProviderRateLimited,
} from "@otter/contracts/failures";

import { retryAt } from "@otter/runtime/connections/provider-failure";

import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as S from "effect/Schema";
import { GMAIL_ACCESS_MISSING_MESSAGE } from "@otter/runtime/identity/google";
import { evaluate } from "@otter/runtime/effects";
import { logger } from "@otter/runtime/logger";
import { nextTurn } from "@otter/runtime/pool";
import { duringActivity, mailActivity } from "../../activity.ts";
import { CurrentLane, isSyncCancelled } from "@otter/runtime/connections/requests";
import { mailboxSession } from "@otter/runtime/connections/session";
import { SendUncertain, type Opened } from "../provider.ts";
import { readSent } from "./answers.ts";
import { gmailFailure, googleFailure } from "./errors.ts";
import { budgetOf, quotaCost, reportQuotaExceeded, spentLastMinute, takeQuota } from "./quota.ts";

const BASE_URL = "https://gmail.googleapis.com/gmail/v1/users/me";

const FOREGROUND_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 15_000, 30_000];
const BACKGROUND_MAX_RETRIES = 6;
const BACKGROUND_TRANSIENT_RETRIES = 3;
const REQUEST_TIMEOUT_MS = 90_000;

type GmailRequest = {
  method?: "POST" | "PUT" | "PATCH" | "DELETE";
  body?: object;
  opened?: Opened;
};

type Exchange = { method: HttpMethod.HttpMethod; body?: string; opened?: Opened };

const gmailClient = Effect.map(httpClient, (client) =>
  client.pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl(BASE_URL)), HttpClient.withScope),
);

function refusal(response: HttpClientResponse.HttpClientResponse, detail: string, now: number) {
  const header = response.headers["retry-after"] ?? null;
  const statusText = Option.getOrUndefined(HttpClientResponse.toWeb(response))?.statusText ?? "";
  return gmailFailure(response.status, statusText, detail, retryAt(header, now));
}

function exchange(path: string, token: string, { method, body, opened }: Exchange) {
  const request = HttpClientRequest.make(method)(path, {
    body: body === undefined ? undefined : HttpBody.raw(body, { contentType: "application/json" }),
  }).pipe(HttpClientRequest.bearerToken(token));
  let refused: { response: HttpClientResponse.HttpClientResponse; at: number } | undefined;
  return Effect.gen(function* () {
    const client = yield* gmailClient;
    const response = yield* client.execute(request).pipe(Effect.mapError(httpCause));
    opened?.mark("answered");
    if (response.status < 200 || response.status >= 300) {
      refused = { response, at: yield* Clock.currentTimeMillis };
      const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
      return yield* Effect.fail(refusal(response, text, refused.at));
    }
    const value = yield* response.json.pipe(Effect.mapError(httpCause));
    opened?.mark("read");
    return value ?? {};
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: REQUEST_TIMEOUT_MS,
      orElse: () =>
        Effect.fail(
          refused
            ? refusal(refused.response, "", refused.at)
            : new DOMException("The request timed out.", "TimeoutError"),
        ),
    }),
    Effect.mapError(googleFailure),
  );
}

function quotaDelay(
  accountId: string,
  error: ProviderRateLimited,
  retries: number,
  background: boolean,
  now: number,
) {
  const { status } = error;
  const retryAfterMs = error.retryAt === null ? 0 : error.retryAt - now;
  const spent = spentLastMinute(accountId, now);
  if (reportQuotaExceeded(accountId, retryAfterMs, now)) {
    logger.info("gmail", `rate limited (${status}): ${error.message}`, {
      spentLastMinute: spent,
      budgetNow: budgetOf(accountId, now),
    });
  }
  if (retries >= (background ? BACKGROUND_MAX_RETRIES : FOREGROUND_RETRY_DELAYS_MS.length)) return;
  if (retryAfterMs > 0) return retryAfterMs;
  return background ? Math.min(1000 * 2 ** retries, 32_000) : FOREGROUND_RETRY_DELAYS_MS[retries];
}

type GmailCall = {
  google: Effect.Success<typeof Google>;
  accountId: string;
  method: string;
  path: string;
  background: boolean;
  opened?: Opened;
  check: Effect.Effect<void, Error>;
};
type Retries = { signedInAgain: boolean; quota: number; transient: number };

const isSubmission = (path: string) => path === "/messages/send" || path === "/drafts/send";
const isCreation = (method: string, path: string) =>
  method === "POST" && (path === "/drafts" || path === "/labels");

function isConfirmedRefusal(error: unknown): boolean {
  return (
    isProviderFailure(error) &&
    error.status !== undefined &&
    error.status !== 408 &&
    error.status < 500
  );
}

const tokenWithinQuota = Effect.fnUntraced(function* (call: GmailCall) {
  const { google, accountId, method, path, opened, check } = call;
  yield* check;
  if (!google.bypassGmailQuota?.(accountId))
    yield* takeQuota(accountId, quotaCost(method, path), opened !== undefined);
  yield* nextTurn;
  yield* check;
  opened?.mark("queued");
  return yield* google.getAccessToken(accountId);
});

function isTransient({ method, path }: GmailCall, error: unknown): boolean {
  if (!isProviderFailure(error)) return false;
  if (!error.status) return error._tag === "ProviderTimedOut" || error._tag === "ProviderOffline";
  return (
    error.status >= 500 ||
    (method === "GET" &&
      error.code === "failedPrecondition" &&
      (path === "/labels" || path.startsWith("/history?")))
  );
}

function transientDelay(call: GmailCall, error: unknown, retries: number): number | undefined {
  const { method, path, background } = call;
  if (!background || isCreation(method, path)) return;
  if (retries >= BACKGROUND_TRANSIENT_RETRIES || !isTransient(call, error)) return;
  return (isProviderFailure(error) && error.status ? 1000 : 2000) * 2 ** retries;
}

const recoverOrFail = Effect.fnUntraced(function* (
  call: GmailCall,
  error: Error,
  retries: Retries,
) {
  const { google, accountId, path, background } = call;
  const api = isProviderFailure(error) ? error : undefined;
  if (api?._tag === "ProviderSignedOut" && api.status === 401 && !retries.signedInAgain) {
    retries.signedInAgain = true;
    yield* google.getAccessToken(accountId, { forceRefresh: true });
    return;
  }
  const rateLimited = api?._tag === "ProviderRateLimited";
  const delay = rateLimited
    ? quotaDelay(accountId, api, retries.quota++, background, yield* Clock.currentTimeMillis)
    : transientDelay(call, error, retries.transient++);
  if (delay !== undefined) return yield* Effect.sleep(delay);
  if (rateLimited) return yield* Effect.fail(api);
  const settingsHaveTheirOwnScope = path.startsWith("/settings/");
  if (api?.code === "insufficientPermissions" && !settingsHaveTheirOwnScope)
    return yield* Effect.fail(
      new ProviderSignedOut({
        message: GMAIL_ACCESS_MISSING_MESSAGE,
        code: api.code,
        status: api.status,
      }),
    );
  return yield* Effect.fail(error);
});

const request = Effect.fnUntraced(
  function* (accountId: string, path: string, init: GmailRequest) {
    const { method = "GET", opened } = init;
    const body = JSON.stringify(init.body);
    const background = (yield* CurrentLane) !== undefined;
    const owner =
      method === "GET" && (opened || background)
        ? mailActivity(accountId)
        : mailboxSession(accountId);
    const check = evaluate(owner.assertActive);
    const google = yield* Google;
    const call: GmailCall = { google, accountId, method, path, background, opened, check };
    const submitting = isSubmission(path);

    const retries: Retries = { signedInAgain: false, quota: 0, transient: 0 };

    for (;;) {
      const token = yield* duringActivity(owner, tokenWithinQuota(call));
      yield* check;
      opened?.mark("signedIn");
      const sent = exchange(path, token, { method, body, opened });
      const answer = yield* Effect.result(submitting ? sent : duringActivity(owner, sent));
      if (Result.isSuccess(answer)) {
        if (!submitting) yield* check;
        return answer.success;
      }
      const error = answer.failure;
      if (submitting && !isConfirmedRefusal(error))
        return yield* new SendUncertain({ cause: error });
      yield* check;
      yield* duringActivity(owner, recoverOrFail(call, error, retries));
    }
  },
  Effect.mapError((error) =>
    isSyncCancelled(error) || S.is(SendUncertain)(error) ? error : googleFailure(error),
  ),
);

/** Gmail's answer, read by `answer`. */
export const askGmail = <A>(
  answer: (value: unknown) => Effect.Effect<A, S.SchemaError>,
  accountId: string,
  path: string,
  init: GmailRequest = {},
) =>
  request(accountId, path, init).pipe(
    Effect.flatMap((value) =>
      answer(value).pipe(
        Effect.mapError(
          () =>
            new OperationFailed({
              message: "Gmail answered in a way Otter doesn't understand.",
              reason: "unreadable_answer",
            }),
        ),
      ),
    ),
  );

/**
 * Gmail accepted the message: its id, when the answer names it. An answer that can't be read
 * never turns an accepted message into a failure, which would invite a second one.
 */
export const submitGmail = (accountId: string, path: string, init: GmailRequest) =>
  Effect.uninterruptible(request(accountId, path, init)).pipe(
    Effect.flatMap((answer) =>
      readSent(answer).pipe(
        Effect.map((sent) => sent.id),
        Effect.orElseSucceed(() => undefined),
      ),
    ),
  );

/** A request whose answer says nothing the caller needs. */
export const tellGmail = (accountId: string, path: string, init: GmailRequest) =>
  Effect.asVoid(request(accountId, path, init));

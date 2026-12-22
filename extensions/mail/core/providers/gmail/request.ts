import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";
import type { z } from "zod";
import { GMAIL_ACCESS_MISSING_MESSAGE } from "@otter/runtime/identity/google";
import { attempt, evaluate } from "@otter/runtime/effects";
import { logger } from "@otter/runtime/logger";
import { platform, type Platform } from "@otter/runtime/platform";
import { nextTurn, requestTimeout, throwIfAborted, unlessAborted } from "@otter/runtime/pool";
import { mailActivity, requestSignal } from "../../activity.ts";
import { CurrentLane } from "@otter/runtime/connections/requests";
import { mailboxSession } from "@otter/runtime/connections/session";
import { SendUncertain, type Opened } from "../provider.ts";
import { sent } from "./answers.ts";
import {
  GmailApiError,
  gmailErrorMessage,
  isSyncPreconditionFailure,
  isNetworkError,
} from "./errors.ts";
import {
  budgetOf,
  inCallersLane,
  quotaCost,
  reportQuotaExceeded,
  spentLastMinute,
  takeQuota,
} from "./quota.ts";

const BASE_URL = "https://gmail.googleapis.com/gmail/v1/users/me";

const FOREGROUND_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 15_000, 30_000];
const BACKGROUND_MAX_RETRIES = 6;
const BACKGROUND_TRANSIENT_RETRIES = 3;
const REQUEST_TIMEOUT_MS = 90_000;

type GmailRequest = {
  method?: "POST" | "PUT" | "PATCH" | "DELETE";
  body?: object;
  background?: boolean;
  opened?: Opened;
};

type Exchange = { method: string; body?: string; opened?: Opened; signal?: AbortSignal };

const exchange = (path: string, token: string, { method, body, opened, signal }: Exchange) =>
  Effect.acquireUseRelease(
    Effect.sync(() => requestTimeout(REQUEST_TIMEOUT_MS, signal)),
    (timeout) =>
      attempt(async (): Promise<unknown> => {
        const response = await fetch(`${BASE_URL}${path}`, {
          method,
          body,
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          signal: timeout.signal,
        });
        throwIfAborted(timeout.signal);
        opened?.mark("answered");
        if (!response.ok) {
          const detail = await response.text().catch(() => "");
          const seconds = Number(response.headers.get("Retry-After"));
          throw new GmailApiError(
            response.status,
            response.statusText,
            detail,
            Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0,
          );
        }
        const text = await response.text();
        throwIfAborted(timeout.signal);
        opened?.mark("read");
        return text ? JSON.parse(text) : {};
      }),
    (timeout, exit) => Effect.sync(() => (Exit.isSuccess(exit) ? timeout.done() : timeout.abort())),
  );

function quotaDelay(accountId: string, error: GmailApiError, retries: number, background: boolean) {
  const { status, body, retryAfterMs } = error;
  const spent = spentLastMinute(accountId);
  if (reportQuotaExceeded(accountId, retryAfterMs)) {
    logger.info("gmail", `rate limited (${status}): ${gmailErrorMessage(body)}`, {
      spentLastMinute: spent,
      budgetNow: budgetOf(accountId),
    });
  }
  if (retries >= (background ? BACKGROUND_MAX_RETRIES : FOREGROUND_RETRY_DELAYS_MS.length)) return;
  if (retryAfterMs > 0) return retryAfterMs;
  return background ? Math.min(1000 * 2 ** retries, 32_000) : FOREGROUND_RETRY_DELAYS_MS[retries];
}

export async function* gmailPages<T extends { nextPageToken?: string }>(
  accountId: string,
  read: (pageToken?: string) => Promise<T>,
  pageToken?: string,
) {
  const owner = mailActivity(accountId);
  const seen = new Set<string>();
  do {
    owner.assertActive();
    if (pageToken) seen.add(pageToken);
    const page = await read(pageToken);
    owner.assertActive();
    pageToken = page.nextPageToken;
    if (pageToken && seen.has(pageToken)) throw new Error("Gmail repeated a page token.");
    yield page;
  } while (pageToken);
}

type GmailCall = {
  google: Platform["google"];
  accountId: string;
  method: string;
  path: string;
  background: boolean;
  opened?: Opened;
  signal: AbortSignal | undefined;
  check: Effect.Effect<void, Error>;
};
type Retries = { signedInAgain: boolean; quota: number; transient: number };

const isSubmission = (path: string) => path === "/messages/send" || path === "/drafts/send";
const isCreation = (method: string, path: string) =>
  method === "POST" && (path === "/drafts" || path === "/labels");

function isConfirmedRefusal(error: unknown): boolean {
  return error instanceof GmailApiError && error.status !== 408 && error.status < 500;
}

const tokenWithinQuota = Effect.fnUntraced(function* (call: GmailCall) {
  const { google, accountId, method, path, opened, signal, check } = call;
  yield* check;
  if (!google.bypassGmailQuota?.(accountId))
    yield* takeQuota(accountId, quotaCost(method, path), opened !== undefined, signal);
  yield* nextTurn;
  yield* check;
  opened?.mark("queued");
  return yield* unlessAborted(
    attempt(() => google.getAccessToken(accountId)),
    signal,
  );
});

function isTransient({ method, path }: GmailCall, error: unknown): boolean {
  if (!(error instanceof GmailApiError)) return isNetworkError(error);
  return (
    error.status >= 500 ||
    (method === "GET" && isSyncPreconditionFailure(path, error.status, error.body))
  );
}

function transientDelay(call: GmailCall, error: unknown, retries: number): number | undefined {
  const { method, path, background } = call;
  if (!background || isCreation(method, path)) return;
  if (retries >= BACKGROUND_TRANSIENT_RETRIES || !isTransient(call, error)) return;
  return (error instanceof GmailApiError ? 1000 : 2000) * 2 ** retries;
}

const recoverOrFail = Effect.fnUntraced(function* (
  call: GmailCall,
  error: Error,
  retries: Retries,
) {
  const { google, accountId, path, background, signal } = call;
  const api = error instanceof GmailApiError ? error : undefined;
  if (api?.status === 401 && !retries.signedInAgain) {
    retries.signedInAgain = true;
    yield* unlessAborted(
      attempt(() => google.getAccessToken(accountId, { forceRefresh: true })),
      signal,
    );
    return;
  }
  const rateLimited = api?.rateLimited;
  const delay = rateLimited
    ? quotaDelay(accountId, api, retries.quota++, background)
    : transientDelay(call, error, retries.transient++);
  if (delay !== undefined) return yield* unlessAborted(Effect.sleep(delay), signal);
  if (rateLimited) return yield* Effect.fail(api);
  const settingsHaveTheirOwnScope = path.startsWith("/settings/");
  if (api?.missingScope && !settingsHaveTheirOwnScope)
    return yield* Effect.fail(new Error(GMAIL_ACCESS_MISSING_MESSAGE, { cause: error }));
  return yield* Effect.fail(error);
});

const request = Effect.fnUntraced(function* (
  accountId: string,
  path: string,
  init: GmailRequest,
): Effect.fn.Return<unknown, Error> {
  const { method = "GET", opened } = init;
  const body = JSON.stringify(init.body);
  const background = init.background || (yield* CurrentLane) !== undefined;
  const owner =
    method === "GET" && (opened || background)
      ? mailActivity(accountId)
      : mailboxSession(accountId);
  const signal = requestSignal(owner, opened?.signal);
  const check = evaluate(() => {
    owner.assertActive();
    throwIfAborted(signal);
  });
  const { google } = platform();
  const call: GmailCall = { google, accountId, method, path, background, opened, signal, check };
  const submitting = isSubmission(path);
  const signalInFlight = submitting ? undefined : signal;
  const retries: Retries = { signedInAgain: false, quota: 0, transient: 0 };

  for (;;) {
    const token = yield* tokenWithinQuota(call);
    yield* check;
    opened?.mark("signedIn");
    const answer = yield* Effect.result(
      exchange(path, token, { method, body, opened, signal: signalInFlight }),
    );
    if (Result.isSuccess(answer)) {
      if (!submitting) yield* check;
      return answer.success;
    }
    const error = answer.failure;
    if (submitting && !isConfirmedRefusal(error)) return yield* new SendUncertain({ cause: error });
    yield* check;
    yield* recoverOrFail(call, error, retries);
  }
});

/** Gmail's answer, read by `answer`. */
export const askGmail = <A>(
  answer: z.ZodType<A>,
  accountId: string,
  path: string,
  init: GmailRequest = {},
): Effect.Effect<A, Error> =>
  request(accountId, path, init).pipe(
    Effect.flatMap((value) => {
      const read = answer.safeParse(value);
      return read.success
        ? Effect.succeed(read.data)
        : Effect.fail(
            new Error("Gmail answered in a way Otter doesn't understand.", { cause: read.error }),
          );
    }),
  );

/**
 * Gmail accepted the message: its id, when the answer names it. An answer that can't be read
 * never turns an accepted message into a failure, which would invite a second one.
 */
export const submitGmail = (
  accountId: string,
  path: string,
  init: GmailRequest,
): Effect.Effect<string | undefined, Error | SendUncertain> =>
  Effect.uninterruptible(request(accountId, path, init)).pipe(
    Effect.map((answer) => sent.safeParse(answer).data?.id),
  );

/** A request whose answer says nothing the caller needs. */
export const tellGmail = (accountId: string, path: string, init: GmailRequest) =>
  Effect.asVoid(request(accountId, path, init));

export async function gmailFetch<T = void>(
  accountId: string,
  path: string,
  init: GmailRequest = {},
): Promise<T> {
  return inCallersLane(request(accountId, path, init)) as Promise<T>;
}

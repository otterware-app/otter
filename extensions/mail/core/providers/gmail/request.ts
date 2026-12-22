import { GMAIL_ACCESS_MISSING_MESSAGE } from "@otter/runtime/identity/google";
import { logger } from "@otter/runtime/logger";
import { platform, type Platform } from "@otter/runtime/platform";
import { raceAbort, requestTimeout, sleepAbortable, throwIfAborted } from "@otter/runtime/pool";
import { mailActivity, requestSignal } from "../../activity.ts";
import { mailboxSession } from "@otter/runtime/connections/session";
import { SendUncertain, type Opened } from "../provider.ts";
import {
  GmailApiError,
  gmailErrorMessage,
  isSyncPreconditionFailure,
  isNetworkError,
} from "./errors.ts";
import {
  acquireQuota,
  budgetOf,
  isBackgroundWork,
  quotaCost,
  reportQuotaExceeded,
  spentLastMinute,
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

async function request<T>(
  path: string,
  token: string,
  {
    method,
    body,
    opened,
    signal,
  }: { method: string; body?: string; opened?: Opened; signal?: AbortSignal },
): Promise<T> {
  const timeout = requestTimeout(REQUEST_TIMEOUT_MS, signal);
  try {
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
    return (text ? JSON.parse(text) : {}) as T;
  } finally {
    timeout.done();
  }
}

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
  check: () => void;
};
type Retries = { signedInAgain: boolean; quota: number; transient: number };

const isSubmission = (path: string) => path === "/messages/send" || path === "/drafts/send";
const isCreation = (method: string, path: string) =>
  method === "POST" && (path === "/drafts" || path === "/labels");

function isConfirmedRefusal(error: unknown): boolean {
  return error instanceof GmailApiError && error.status !== 408 && error.status < 500;
}

async function tokenWithinQuota(call: GmailCall): Promise<string> {
  const { google, accountId, method, path, opened, signal, check } = call;
  check();
  if (!google.bypassGmailQuota?.(accountId)) {
    await acquireQuota(accountId, quotaCost(method, path), opened !== undefined, signal);
  }
  check();
  opened?.mark("queued");
  return raceAbort(google.getAccessToken(accountId), signal);
}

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

async function recoverOrThrow(call: GmailCall, error: unknown, retries: Retries): Promise<void> {
  const { google, accountId, path, background, signal } = call;
  const api = error instanceof GmailApiError ? error : undefined;
  if (api?.status === 401 && !retries.signedInAgain) {
    retries.signedInAgain = true;
    await raceAbort(google.getAccessToken(accountId, { forceRefresh: true }), signal);
    return;
  }
  const rateLimited = api?.rateLimited;
  const delay = rateLimited
    ? quotaDelay(accountId, api, retries.quota++, background)
    : transientDelay(call, error, retries.transient++);
  if (delay !== undefined) return sleepAbortable(delay, signal);
  if (rateLimited) throw api;
  const settingsHaveTheirOwnScope = path.startsWith("/settings/");
  if (api?.missingScope && !settingsHaveTheirOwnScope)
    throw new Error(GMAIL_ACCESS_MISSING_MESSAGE, { cause: error });
  throw error;
}

export async function gmailFetch<T = void>(
  accountId: string,
  path: string,
  init: GmailRequest = {},
): Promise<T> {
  const { method = "GET", opened } = init;
  const body = JSON.stringify(init.body);
  const background = init.background || isBackgroundWork();
  const owner =
    method === "GET" && (opened || background)
      ? mailActivity(accountId)
      : mailboxSession(accountId);
  const signal = requestSignal(owner, opened?.signal);
  const check = () => {
    owner.assertActive();
    throwIfAborted(signal);
  };
  const { google } = platform();
  const call: GmailCall = { google, accountId, method, path, background, opened, signal, check };
  const submitting = isSubmission(path);
  const signalInFlight = submitting ? undefined : signal;
  const retries: Retries = { signedInAgain: false, quota: 0, transient: 0 };

  for (;;) {
    const token = await tokenWithinQuota(call);
    check();
    opened?.mark("signedIn");
    try {
      const data = await request<T>(path, token, {
        method,
        body,
        opened,
        signal: signalInFlight,
      });
      if (!submitting) check();
      return data;
    } catch (error) {
      if (submitting && !isConfirmedRefusal(error)) throw new SendUncertain({ cause: error });
      check();
      await recoverOrThrow(call, error, retries);
    }
  }
}

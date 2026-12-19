import { GMAIL_ACCESS_MISSING_MESSAGE } from "@otter/runtime/identity/google";
import { logger } from "@otter/runtime/logger";
import { platform } from "@otter/runtime/platform";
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

export async function gmailFetch<T = void>(
  accountId: string,
  path: string,
  init: GmailRequest = {},
): Promise<T> {
  const { method = "GET", opened } = init;
  const body = JSON.stringify(init.body);
  // The phone and web hosts cannot carry the sync tier across awaits.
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
  const google = platform().google;
  const submitting = path === "/messages/send" || path === "/drafts/send";
  const creating = method === "POST" && (path === "/drafts" || path === "/labels");
  let refreshed = false;
  let quotaRetries = 0;
  let transientRetries = 0;

  for (;;) {
    check();
    if (!google.bypassGmailQuota?.(accountId)) {
      await acquireQuota(accountId, quotaCost(method, path), opened !== undefined, signal);
    }
    check();
    opened?.mark("queued");
    const token = await raceAbort(google.getAccessToken(accountId), signal);
    check();
    opened?.mark("signedIn");
    try {
      // Once a send is in flight, let it confirm delivery even if its mailbox closes.
      const data = await request<T>(path, token, {
        method,
        body,
        opened,
        signal: submitting ? undefined : signal,
      });
      if (!submitting) check();
      return data;
    } catch (error) {
      const api = error instanceof GmailApiError ? error : undefined;
      // Only a confirmed refusal is safe to replay. Sent can resolve a lost acknowledgement.
      if (submitting && (!api || api.status === 408 || api.status >= 500)) {
        throw new SendUncertain({ cause: error });
      }
      check();
      if (api?.status === 401 && !refreshed) {
        refreshed = true;
        await raceAbort(google.getAccessToken(accountId, { forceRefresh: true }), signal);
        continue;
      }
      if (api?.rateLimited) {
        const delay = quotaDelay(accountId, api, quotaRetries++, background);
        if (delay === undefined) throw api;
        await sleepAbortable(delay, signal);
        continue;
      }
      const transient = api
        ? api.status >= 500 ||
          (method === "GET" && isSyncPreconditionFailure(path, api.status, api.body))
        : isNetworkError(error);
      if (background && !creating && transient && transientRetries < BACKGROUND_TRANSIENT_RETRIES) {
        await sleepAbortable((api ? 1000 : 2000) * 2 ** transientRetries++, signal);
        continue;
      }
      // Settings (signatures) have their own optional scope.
      if (api?.missingScope && !path.startsWith("/settings/")) {
        throw new Error(GMAIL_ACCESS_MISSING_MESSAGE, { cause: error });
      }
      throw error;
    }
  }
}

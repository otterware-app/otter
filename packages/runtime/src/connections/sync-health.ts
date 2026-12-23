import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import { captureContext } from "../scope.ts";
import { backendState } from "../scope.ts";
import type { ReportTags } from "@otter/shared/error-reports";

import { logger } from "../logger.ts";
import { isSignedIn } from "./sign-in-state.ts";
import type { syncReason } from "./provider-failure.ts";
import { imapHostOf, providerKindOf } from "./account-store.ts";
import { knownImapServer } from "./imap-discovery.ts";

type Lane = "mail" | "calendar";

/** Failing this long while awake is a mailbox the user can't fix: reported once a run. */
export const STALE_MS = 6 * 60 * 60_000;
/** Retries come every 10 minutes at most while awake: a longer gap is sleep or a quit, and doesn't count. */
const MAX_GAP_MS = 30 * 60_000;

const failing = backendState(() => new Map<string, { at: number | null; failingMs: number }>());
const reported = backendState(() => new Set<string>());

export function syncTags(accountId: string): ReportTags {
  const provider = providerKindOf(accountId);
  if (provider !== "imap") return { provider };
  return { provider, server: knownImapServer(imapHostOf(accountId)) };
}

export function syncSucceeded(lane: Lane, accountId: string): void {
  failing.current().delete(`${lane}:${accountId}`);
}

/** Offline, signed out or rate limited the user can see; every other failure adds up until a success. */
export function syncFailed(
  lane: Lane,
  accountId: string,
  err: unknown,
  kind: ReturnType<typeof syncReason>,
): void {
  const key = `${lane}:${accountId}`;
  const now = Context.get(captureContext(), Clock.Clock).currentTimeMillisUnsafe();
  const last = failing.current().get(key);
  if (kind === "network" || kind === "auth" || !isSignedIn(accountId)) {
    if (last) last.at = null;
    return;
  }
  const gap = last?.at != null ? now - last.at : 0;
  const failingMs = (last?.failingMs ?? 0) + (gap <= MAX_GAP_MS ? gap : 0);
  failing.current().set(key, { at: now, failingMs });
  if (failingMs < STALE_MS || reported.current().has(key)) return;
  reported.current().add(key);
  // The mailbox in the message keeps deduplication from dropping a second mailbox's report.
  const message = `${lane === "mail" ? "Mail" : "Calendar"} hasn't synced in ${STALE_MS / 3_600_000} hours: ${accountId}`;
  logger.error("sync-health", message, {
    error: new Error(message, { cause: err }),
    tags: { ...syncTags(accountId), reason: kind ?? "error" },
  });
}

export function forgetSyncHealth(accountId: string): void {
  for (const lane of ["mail", "calendar"]) failing.current().delete(`${lane}:${accountId}`);
}

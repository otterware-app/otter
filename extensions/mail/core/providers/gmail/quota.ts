import { backendCache } from "@otter/runtime/cache";
import { platform } from "@otter/runtime/platform";
import { sleepAbortable, throwIfAborted } from "@otter/runtime/pool";
import { mailboxSession } from "@otter/runtime/connections/session";
import type { Lane } from "../provider.ts";

// Full-format fetches cost more quota than Google's published method costs.
const UNITS_PER_MINUTE_LIMIT = 6_000;
/**
 * What a minute may spend (a full minute of refill plus one full burst): it
 * starts below the limit, where a big sync settled on a real mailbox (Gmail
 * counts a little more than the table), and never goes past MAX_BUDGET.
 */
const START_BUDGET = UNITS_PER_MINUTE_LIMIT * 0.8;
const MAX_BUDGET = UNITS_PER_MINUTE_LIMIT * 0.95;
const CAPACITY = 600;
/** After a refusal the budget never drops below this, and climbs back this much a minute. */
const MIN_BUDGET = UNITS_PER_MINUTE_LIMIT * 0.2;
const RECOVERY_PER_MINUTE = UNITS_PER_MINUTE_LIMIT * 0.01;
const RESERVE: Record<Lane, number> = { sync: 100, backfill: 200, prefetch: 300 };
/** Background tiers, most urgent first: each yields to those before it. */
const TIERS: Lane[] = ["sync", "backfill", "prefetch"];
const COOLDOWN_MS = 60_000;

type Bucket = {
  tokens: number;
  updatedAt: number;
  budget: number;
  cooldownUntil: number;
  foregroundWaiting: number;
  waiting: Record<Lane, number>;
};

const buckets = backendCache(() => new Map<string, Bucket>());
const spent = backendCache(() => new Map<string, [number, number][]>());

export function budgetOf(accountId: string): number {
  return Math.round(bucketFor(accountId).budget);
}

export function spentLastMinute(accountId: string): number {
  const recent = (spent().get(accountId) ?? []).filter(([at]) => at > Date.now() - 60_000);
  spent().set(accountId, recent);
  return recent.reduce((sum, [, units]) => sum + units, 0);
}

function record(accountId: string, units: number): void {
  const list = spent().get(accountId) ?? [];
  list.push([Date.now(), units]);
  if (list.length > 2000) list.splice(0, list.length - 1000);
  spent().set(accountId, list);
}
const tier = backendCache(() => platform().asyncContext<Lane>());

function bucketFor(accountId: string): Bucket {
  let bucket = buckets().get(accountId);
  if (!bucket) {
    bucket = {
      tokens: CAPACITY,
      updatedAt: Date.now(),
      budget: START_BUDGET,
      cooldownUntil: 0,
      foregroundWaiting: 0,
      waiting: { sync: 0, backfill: 0, prefetch: 0 },
    };
    buckets().set(accountId, bucket);
  }
  const now = Date.now();
  const elapsed = now - bucket.updatedAt;
  bucket.budget = Math.min(MAX_BUDGET, bucket.budget + (elapsed / 60_000) * RECOVERY_PER_MINUTE);
  bucket.tokens = Math.min(CAPACITY, bucket.tokens + (elapsed / 1000) * unitsPerSecond(bucket));
  bucket.updatedAt = now;
  return bucket;
}

function unitsPerSecond(bucket: Bucket): number {
  return Math.max(1, (bucket.budget - CAPACITY) / 60);
}

export function inTier<T>(lane: Lane, fn: () => Promise<T>): Promise<T> {
  return tier().run(lane, fn);
}

export function isBackgroundWork(): boolean {
  return tier().get() !== undefined;
}

export function isCoolingDown(accountId: string): boolean {
  return Date.now() < bucketFor(accountId).cooldownUntil;
}

/** `opened`: the user waits on it, so it never waits here; it borrows from the next seconds. */
export async function acquireQuota(
  accountId: string,
  units: number,
  opened = false,
  signal?: AbortSignal,
): Promise<void> {
  const owner = mailboxSession(accountId);
  throwIfAborted(signal);
  const current = tier().get();
  if (current === undefined || opened) {
    let bucket = bucketFor(accountId);
    if (opened || bucket.tokens >= units) {
      bucket.tokens -= units;
      record(accountId, units);
      return;
    }
    bucket.foregroundWaiting += 1;
    try {
      while (bucket.tokens < units) {
        await sleepAbortable(((units - bucket.tokens) / unitsPerSecond(bucket)) * 1000, signal);
        owner.assertActive();
        bucket = bucketFor(accountId);
      }
      bucket.tokens -= units;
      record(accountId, units);
    } finally {
      bucket.foregroundWaiting -= 1;
    }
    return;
  }

  const ahead = TIERS.slice(0, TIERS.indexOf(current));
  const counted = bucketFor(accountId);
  counted.waiting[current] += 1;
  try {
    for (;;) {
      owner.assertActive();
      const bucket = bucketFor(accountId);
      const now = Date.now();
      if (now < bucket.cooldownUntil) {
        await sleepAbortable(bucket.cooldownUntil - now, signal);
        continue;
      }
      const needed = units + RESERVE[current];
      const yielding =
        bucket.foregroundWaiting > 0 || ahead.some((lane) => bucket.waiting[lane] > 0);
      if (!yielding && bucket.tokens >= needed) {
        bucket.tokens -= units;
        record(accountId, units);
        return;
      }
      await sleepAbortable(
        Math.max(50, ((needed - bucket.tokens) / unitsPerSecond(bucket)) * 1000),
        signal,
      );
    }
  } finally {
    counted.waiting[current] -= 1;
  }
}

/**
 * Gmail said the quota is exhausted: drain the bucket so everyone slows down,
 * bring the minute's budget down to what it let through, and keep background
 * work away for `retryAfterMs` (at least COOLDOWN_MS). Refusals of requests
 * already in flight are the same event: false for those.
 */
export function reportQuotaExceeded(accountId: string, retryAfterMs: number): boolean {
  const bucket = bucketFor(accountId);
  bucket.tokens = 0;
  const now = Date.now();
  if (now < bucket.cooldownUntil) return false;
  const used = spentLastMinute(accountId);
  const allowed = used > bucket.budget * 0.3 ? used * 0.9 : bucket.budget * 0.8;
  bucket.budget = Math.max(MIN_BUDGET, Math.min(bucket.budget, allowed));
  bucket.cooldownUntil = now + Math.max(retryAfterMs, COOLDOWN_MS);
  return true;
}

type Price = [method: string, path: RegExp, units: number, fullFormatUnits?: number];

const FIRST_MATCHING_PRICE: Price[] = [
  ["ANY", /^\/profile$/, 1],
  ["GET", /^\/labels/, 1],
  ["ANY", /^\/labels/, 5],
  ["GET", /^\/settings\/sendAs/, 1],
  ["ANY", /^\/settings\/sendAs/, 100],
  ["ANY", /^\/history/, 2],
  ["ANY", /^\/(watch|messages\/send|drafts\/send)$/, 100],
  ["ANY", /^\/(stop|messages\/batch(Delete|Modify))$/, 50],

  ["GET", /^\/messages$/, 5],
  ["ANY", /^\/messages$/, 25],
  ["ANY", /^\/messages\/[^/]*\/(attachments|trash)(\/|$)/, 20],
  ["ANY", /^\/messages\/[^/]*\/(modify|untrash)(\/|$)/, 5],
  ["DELETE", /^\/messages\//, 10],
  ["ANY", /^\/messages\//, 20, 50],

  ["ANY", /^\/threads$/, 10],
  ["ANY", /^\/threads\/[^/]*\/trash(\/|$)/, 20],
  ["ANY", /^\/threads\/[^/]*\/(modify|untrash)(\/|$)/, 10],
  ["DELETE", /^\/threads\//, 20],
  ["ANY", /^\/threads\//, 40, 100],

  ["GET", /^\/drafts$/, 5],
  ["ANY", /^\/drafts$/, 10],
  ["PUT", /^\/drafts\//, 15],
  ["DELETE", /^\/drafts\//, 10],

  ["ANY", /^/, 20],
];

export function quotaCost(method: string, path: string): number {
  const resource = path.split("?")[0]!;
  const [, , units, fullFormatUnits = units] = FIRST_MATCHING_PRICE.find(
    ([priced, pattern]) => (priced === "ANY" || priced === method) && pattern.test(resource),
  )!;
  return /[?&]format=full\b/.test(path) ? fullFormatUnits : units;
}

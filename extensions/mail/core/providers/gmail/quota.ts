import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { backendState } from "@otter/runtime/scope";
import { evaluate } from "@otter/runtime/effects";
import { CurrentLane, type Lane } from "@otter/runtime/connections/requests";
import { mailboxSession, type MailboxSession } from "@otter/runtime/connections/session";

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

const buckets = backendState(() => new Map<string, Bucket>());
const spent = backendState(() => new Map<string, [number, number][]>());

export function budgetOf(accountId: string, now: number): number {
  return Math.round(bucketFor(accountId, now).budget);
}

export function spentLastMinute(accountId: string, now: number): number {
  const recent = (spent.current().get(accountId) ?? []).filter(([at]) => at > now - 60_000);
  spent.current().set(accountId, recent);
  return recent.reduce((sum, [, units]) => sum + units, 0);
}

function record(accountId: string, units: number, now: number): void {
  const list = spent.current().get(accountId) ?? [];
  list.push([now, units]);
  if (list.length > 2000) list.splice(0, list.length - 1000);
  spent.current().set(accountId, list);
}

function bucketFor(accountId: string, now: number): Bucket {
  let bucket = buckets.current().get(accountId);
  if (!bucket) {
    bucket = {
      tokens: CAPACITY,
      updatedAt: now,
      budget: START_BUDGET,
      cooldownUntil: 0,
      foregroundWaiting: 0,
      waiting: { sync: 0, backfill: 0, prefetch: 0 },
    };
    buckets.current().set(accountId, bucket);
  }
  const elapsed = now - bucket.updatedAt;
  bucket.budget = Math.min(MAX_BUDGET, bucket.budget + (elapsed / 60_000) * RECOVERY_PER_MINUTE);
  bucket.tokens = Math.min(CAPACITY, bucket.tokens + (elapsed / 1000) * unitsPerSecond(bucket));
  bucket.updatedAt = now;
  return bucket;
}

function unitsPerSecond(bucket: Bucket): number {
  return Math.max(1, (bucket.budget - CAPACITY) / 60);
}

export function isCoolingDown(accountId: string, now: number): boolean {
  return now < (buckets.current().get(accountId)?.cooldownUntil ?? 0);
}

const spend = (accountId: string, bucket: Bucket, units: number) => {
  bucket.tokens -= units;
  record(accountId, units, bucket.updatedAt);
};

const refill = (bucket: Bucket, needed: number) =>
  ((needed - bucket.tokens) / unitsPerSecond(bucket)) * 1000;

/** `opened`: the user waits on it, so it never waits here; it borrows from the next seconds. */
export const takeQuota = Effect.fnUntraced(function* (
  accountId: string,
  units: number,
  opened = false,
) {
  const owner = mailboxSession(accountId);
  const lane = yield* CurrentLane;
  if (lane && !opened) return yield* takeInTurn(owner, lane, units);

  const initial = bucketFor(accountId, yield* Clock.currentTimeMillis);
  if (opened || initial.tokens >= units) return spend(accountId, initial, units);
  const enough = Effect.gen(function* () {
    let bucket = initial;
    while (bucket.tokens < units) {
      yield* Effect.sleep(refill(bucket, units));
      yield* evaluate(owner.assertActive);
      bucket = bucketFor(accountId, yield* Clock.currentTimeMillis);
    }
    spend(accountId, bucket, units);
  });
  initial.foregroundWaiting += 1;
  yield* enough.pipe(Effect.ensuring(Effect.sync(() => (initial.foregroundWaiting -= 1))));
});

const takeInTurn = (owner: MailboxSession, lane: Lane, units: number) => {
  const { accountId } = owner;
  const ahead = TIERS.slice(0, TIERS.indexOf(lane));
  const needed = units + RESERVE[lane];
  const turn = Effect.gen(function* () {
    for (;;) {
      yield* evaluate(owner.assertActive);
      const now = yield* Clock.currentTimeMillis;
      const bucket = bucketFor(accountId, now);
      const cooldown = bucket.cooldownUntil - now;
      if (cooldown > 0) {
        yield* Effect.sleep(cooldown);
        continue;
      }
      const yielding =
        bucket.foregroundWaiting > 0 || ahead.some((other) => bucket.waiting[other] > 0);
      if (!yielding && bucket.tokens >= needed) return spend(accountId, bucket, units);
      yield* Effect.sleep(Math.max(50, refill(bucket, needed)));
    }
  });
  return Effect.flatMap(Clock.currentTimeMillis, (now) => {
    const { waiting } = bucketFor(accountId, now);
    waiting[lane] += 1;
    return turn.pipe(Effect.ensuring(Effect.sync(() => (waiting[lane] -= 1))));
  });
};

/**
 * Gmail said the quota is exhausted: drain the bucket so everyone slows down,
 * bring the minute's budget down to what it let through, and keep background
 * work away for `retryAfterMs` (at least COOLDOWN_MS). Refusals of requests
 * already in flight are the same event: false for those.
 */
export function reportQuotaExceeded(accountId: string, retryAfterMs: number, now: number): boolean {
  const bucket = bucketFor(accountId, now);
  bucket.tokens = 0;
  if (now < bucket.cooldownUntil) return false;
  const used = spentLastMinute(accountId, now);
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

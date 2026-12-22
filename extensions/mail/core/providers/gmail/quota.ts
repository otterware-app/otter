import * as Effect from "effect/Effect";
import { backendCache } from "@otter/runtime/cache";
import { evaluate } from "@otter/runtime/effects";
import { platform } from "@otter/runtime/platform";
import { throwIfAborted, unlessAborted } from "@otter/runtime/pool";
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

export function isCoolingDown(accountId: string): boolean {
  return Date.now() < bucketFor(accountId).cooldownUntil;
}

const spend = (accountId: string, bucket: Bucket, units: number) => {
  bucket.tokens -= units;
  record(accountId, units);
};

const refill = (bucket: Bucket, needed: number) =>
  ((needed - bucket.tokens) / unitsPerSecond(bucket)) * 1000;

/** `opened`: the user waits on it, so it never waits here; it borrows from the next seconds. */
export const takeQuota = Effect.fnUntraced(function* (
  accountId: string,
  units: number,
  opened = false,
  signal?: AbortSignal,
) {
  const owner = mailboxSession(accountId);
  yield* evaluate(() => throwIfAborted(signal));
  const lane = yield* CurrentLane;
  if (lane && !opened) return yield* takeInTurn(owner, lane, units, signal);

  const now = bucketFor(accountId);
  if (opened || now.tokens >= units) return spend(accountId, now, units);
  const enough = Effect.gen(function* () {
    let bucket = now;
    while (bucket.tokens < units) {
      yield* wait(refill(bucket, units), signal);
      yield* evaluate(owner.assertActive);
      bucket = bucketFor(accountId);
    }
    spend(accountId, bucket, units);
  });
  now.foregroundWaiting += 1;
  yield* enough.pipe(Effect.ensuring(Effect.sync(() => (now.foregroundWaiting -= 1))));
});

const takeInTurn = (
  owner: MailboxSession,
  lane: Lane,
  units: number,
  signal: AbortSignal | undefined,
) => {
  const { accountId } = owner;
  const ahead = TIERS.slice(0, TIERS.indexOf(lane));
  const needed = units + RESERVE[lane];
  const turn = Effect.gen(function* () {
    for (;;) {
      yield* evaluate(owner.assertActive);
      const bucket = bucketFor(accountId);
      const cooldown = bucket.cooldownUntil - Date.now();
      if (cooldown > 0) {
        yield* wait(cooldown, signal);
        continue;
      }
      const yielding =
        bucket.foregroundWaiting > 0 || ahead.some((other) => bucket.waiting[other] > 0);
      if (!yielding && bucket.tokens >= needed) return spend(accountId, bucket, units);
      yield* wait(Math.max(50, refill(bucket, needed)), signal);
    }
  });
  return Effect.suspend(() => {
    const { waiting } = bucketFor(accountId);
    waiting[lane] += 1;
    return turn.pipe(Effect.ensuring(Effect.sync(() => (waiting[lane] -= 1))));
  });
};

const wait = (ms: number, signal: AbortSignal | undefined) =>
  unlessAborted(Effect.sleep(ms), signal);

export const acquireQuota = (...params: Parameters<typeof takeQuota>) =>
  inCallersLane(takeQuota(...params));

/** Runs what a Promise caller asked for in the lane `inTier` put it in. */
export const inCallersLane = <A>(work: Effect.Effect<A, Error>) =>
  Effect.runPromise(Effect.provideService(work, CurrentLane, tier().get()));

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

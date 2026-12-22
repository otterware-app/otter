import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as S from "effect/Schema";
import { attempt, evaluate } from "@otter/runtime/effects";
import { jobsByKey } from "@otter/runtime/jobs";
import type { SenderAvatarResult } from "@otter/contracts/mail-operations";
import { backendCache } from "@otter/runtime/cache";
/**
 * Sender avatars. Gmail exposes no sender photos, so this resolves them from
 * side channels, best first:
 *   1. Google People API (contacts + "other contacts") — real profile photos
 *   2. Gravatar
 *   3. The sender domain's favicon/logo (Google s2, then DuckDuckGo icons;
 *      tried for the exact domain and its registrable root, skipped for
 *      free-mail domains)
 * Results — including misses — are cached in the mail store's kv table so each
 * sender costs at most one network cascade per TTL window.
 */

import { fetchImageAsDataUrl as fetchImage } from "@otter/runtime/images";
import { fromBase64, sha256Hex } from "@otter/shared/bytes";
import { logger } from "@otter/runtime/logger";
import { platform } from "@otter/runtime/platform";
import { findProvider } from "../providers/index.ts";
import { FREEMAIL_DOMAINS } from "../accounts/freemail.ts";
import { getKv, setKv } from "./mail-store.ts";

const HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 6_000;

const cacheEntry = S.Struct({
  dataUrl: S.NullOr(S.String),
  isLogo: S.optional(S.Boolean),
  fetchedAt: S.Finite,
});
const decodeCacheEntry = S.decodeUnknownSync(cacheEntry);

type CacheEntry = typeof cacheEntry.Type;

const lookups = backendCache(() => jobsByKey<string, SenderAvatarResult, Error>());

// v2: bumped when the source cascade changes so stale misses re-resolve.
function cacheKey(email: string): string {
  return `avatar2:${email}`;
}

const people = S.Struct({
  results: S.optional(
    S.mutable(
      S.Array(
        S.Struct({
          person: S.optional(
            S.Struct({
              photos: S.optional(
                S.mutable(
                  S.Array(S.Struct({ url: S.optional(S.String), default: S.optional(S.Boolean) })),
                ),
              ),
              emailAddresses: S.optional(
                S.mutable(S.Array(S.Struct({ value: S.optional(S.String) }))),
              ),
            }),
          ),
        }),
      ),
    ),
  ),
});
const decodePeople = S.decodeUnknownSync(people);

type PeopleResults = NonNullable<(typeof people.Type)["results"]>;

function photoFromPeopleResults(results: PeopleResults, email: string): string | null {
  for (const result of results) {
    const person = result.person;
    if (!person) continue;
    const matches = (person.emailAddresses ?? []).some((e) => e.value?.toLowerCase() === email);
    if (!matches) continue;
    const photo = (person.photos ?? []).find((p) => p.url && !p.default);
    if (photo?.url) return photo.url;
  }
  return null;
}

const fromPeopleApi = Effect.fnUntraced(function* (accountId: string, email: string) {
  const token = yield* attempt(() => platform().google.getAccessToken(accountId));
  const headers = { Authorization: `Bearer ${token}` };
  const query = encodeURIComponent(email);
  const readMask = "readMask=photos,emailAddresses";
  const endpoints = [
    `https://people.googleapis.com/v1/people:searchContacts?query=${query}&${readMask}`,
    `https://people.googleapis.com/v1/otherContacts:search?query=${query}&${readMask}`,
  ];
  for (const endpoint of endpoints) {
    const results = yield* attempt(async (signal) => {
      const response = await fetch(endpoint, {
        headers,
        signal,
      });
      return response.ok ? (decodePeople(await response.json()).results ?? []) : [];
    }).pipe(Effect.timeout(FETCH_TIMEOUT_MS));
    const photo = photoFromPeopleResults(results, email);
    if (!photo) continue;
    const dataUrl = yield* fetchImage(photo.includes("=") ? photo : `${photo}=s128`);
    if (dataUrl) return dataUrl;
  }
  return null;
});

const fromGravatar = (email: string) =>
  Effect.flatMap(sha256Hex(email), (hash) =>
    fetchImage(`https://www.gravatar.com/avatar/${hash}?s=128&d=404`),
  );

function pngWidth(dataUrl: string): number {
  const base64 = dataUrl.split(",")[1] ?? "";
  const bytes = fromBase64(base64);
  if (bytes.length < 24) return 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(0) === 0x89504e47 ? view.getUint32(16) : 0;
}

function registrableDomain(domain: string): string {
  const parts = domain.split(".");
  if (parts.length <= 2) return domain;
  const secondLevel = new Set(["co", "com", "org", "net", "ac", "gov", "edu"]);
  const take = secondLevel.has(parts[parts.length - 2]) ? 3 : 2;
  return parts.slice(-take).join(".");
}

const domainLogoFor = Effect.fnUntraced(function* (domain: string) {
  const name = encodeURIComponent(domain);
  const s2 = yield* fetchImage(`https://www.google.com/s2/favicons?domain=${name}&sz=64`);
  if (s2 && pngWidth(s2) >= 32) return s2;
  return yield* fetchImage(`https://icons.duckduckgo.com/ip3/${name}.ico`);
});

const fromDomainLogo = Effect.fnUntraced(function* (email: string) {
  const domain = email.split("@")[1];
  if (!domain || FREEMAIL_DOMAINS.has(domain)) return null;
  const exact = yield* domainLogoFor(domain);
  if (exact) return exact;
  const root = registrableDomain(domain);
  return root !== domain && !FREEMAIL_DOMAINS.has(root) ? yield* domainLogoFor(root) : null;
});

const orNone = (source: Effect.Effect<string | null, Error>) =>
  Effect.orElseSucceed(source, () => null);

const resolveAvatar = Effect.fnUntraced(function* (accountId: string, email: string) {
  const hasContacts = findProvider(accountId)?.kind === "gmail";
  const photo =
    (hasContacts ? yield* orNone(fromPeopleApi(accountId, email)) : null) ||
    (yield* orNone(fromGravatar(email)));
  if (photo) return { dataUrl: photo, isLogo: false };
  const logo = yield* orNone(fromDomainLogo(email));
  return logo ? { dataUrl: logo, isLogo: true } : { dataUrl: null };
});

function cachedAvatar(email: string): SenderAvatarResult | null {
  try {
    const entry = decodeCacheEntry(JSON.parse(getKv(cacheKey(email)) ?? "null"));
    const fresh = Date.now() - entry.fetchedAt < (entry.dataUrl ? HIT_TTL_MS : MISS_TTL_MS);
    if (!fresh || (entry.dataUrl && entry.isLogo === undefined)) return null;
    return { dataUrl: entry.dataUrl, isLogo: entry.isLogo };
  } catch {
    return null; // none, or a corrupt one: fetch it again
  }
}

export const getSenderAvatar = Effect.fn("Mail.senderAvatar")(function* (
  accountId: string,
  email: string,
): Effect.fn.Return<SenderAvatarResult, Error> {
  const normalized = email.trim().toLowerCase();
  if (!normalized.includes("@")) return { dataUrl: null };
  const cached = cachedAvatar(normalized);
  if (cached) return cached;

  const lookup = Effect.gen(function* () {
    const avatar: SenderAvatarResult = yield* resolveAvatar(accountId, normalized);
    const entry: CacheEntry = { ...avatar, fetchedAt: Date.now() };
    yield* evaluate(() => setKv(cacheKey(normalized), JSON.stringify(entry)));
    logger.debug("avatar-store", "resolved sender avatar", {
      email: normalized,
      hit: avatar.dataUrl != null,
    });
    return avatar;
  });
  // Rows showing the same sender share one lookup, which outlives the first to leave.
  return yield* Fiber.join(lookups().start(normalized, lookup));
});

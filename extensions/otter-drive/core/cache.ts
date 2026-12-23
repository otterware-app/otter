import * as Clock from "effect/Clock";
import { backendState, broadcast, getOtterUser } from "@otter/core/extension-kit";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type { DriveArtifact, DriveFolder } from "../shared/operations.ts";
import type { Artifact } from "./answers.ts";

type Link = { version: number; url: string; expiresAt: string; contentType: string };

function recent<K, A>(ttl: number) {
  const values = new Map<K, { at: number; load: Effect.Effect<A, Error> }>();
  return {
    get: Effect.fnUntraced(function* (key: K, read: Effect.Effect<A, Error>) {
      const current = values.get(key);
      const at = yield* Clock.currentTimeMillis;
      if (current && at - current.at < ttl) return yield* current.load;
      const load: Effect.Effect<A, Error> = yield* Effect.cached(
        read.pipe(
          Effect.onError(() =>
            Effect.sync(() => {
              if (values.get(key)?.load === load) values.delete(key);
            }),
          ),
        ),
      );
      values.set(key, { at, load });
      return yield* load;
    }),
    set(key: K, value: A, at: number) {
      values.set(key, { at, load: Effect.succeed(value) });
    },
    remove(key: K) {
      values.delete(key);
    },
    clear() {
      values.clear();
    },
  };
}

function createCache(user: string) {
  return {
    user,
    folders: recent<string, DriveFolder[]>(30_000),
    documents: recent<string, Artifact>(60_000),
    search: recent<string, DriveArtifact[]>(60_000),
    links: new Map<string, Link>(),
    thumbnails: new Map<string, string>(),
    lastListed: new Map<string, DriveArtifact[]>(),
    userId: undefined as string | undefined,
    /** Settles when this account's Drive ends here: signed out, or another signed in. */
    ended: Deferred.makeUnsafe<void>(),
  };
}

export type DriveCache = ReturnType<typeof createCache>;
const host = backendState((): { cache?: DriveCache } => ({}));

export function releaseCache() {
  const state = host.current();
  const old = state.cache;
  state.cache = undefined;
  if (old) Deferred.doneUnsafe(old.ended, Effect.void);
}

export function cacheFor(user: string): DriveCache {
  const state = host.current();
  if (state.cache?.user !== user) {
    releaseCache();
    state.cache = createCache(user);
  }
  return state.cache;
}

export function current(cache: DriveCache) {
  return host.current().cache === cache && getOtterUser()?.id === cache.user;
}

export function seen(cache: DriveCache, list: Artifact[], at: number) {
  for (const raw of list) {
    cache.documents.set(raw.id, raw, at);
    if (raw.preview && raw.currentVersion)
      cache.links.set(raw.id, { ...raw.preview, version: raw.currentVersion.number });
    else cache.links.delete(raw.id);
  }
}

export function forget(id?: string) {
  const cache = host.current().cache;
  if (!cache) return;
  if (id) {
    cache.documents.remove(id);
    cache.links.delete(id);
    cache.thumbnails.delete(id);
  } else cache.folders.clear();
  cache.search.clear();
}

export function changedElsewhere() {
  const cache = host.current().cache;
  if (cache) {
    forget();
    cache.documents.clear();
    cache.lastListed.clear();
    cache.links.clear();
    cache.thumbnails.clear();
  }
  broadcast("otterDrive:changed", null);
}

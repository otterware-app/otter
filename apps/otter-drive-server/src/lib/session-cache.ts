import * as S from "effect/Schema";
import { useSyncExternalStore } from "react";

interface SessionCacheEntry<T> {
  savedAt: number;
  value: T;
}

export function sessionReader<A>(value: S.Decoder<A>) {
  const decode = S.decodeUnknownSync(S.Struct({ savedAt: S.Finite, value }));
  return (key: string, maxAge: number): SessionCacheEntry<A> | undefined => {
    if (typeof sessionStorage === "undefined") return undefined;
    try {
      const entry = decode(JSON.parse(sessionStorage.getItem(key) ?? "null"));
      if (Date.now() - entry.savedAt > maxAge) return undefined;
      return entry;
    } catch {
      return undefined;
    }
  };
}
export function writeSessionCache<T>(key: string, value: T): T {
  if (typeof sessionStorage !== "undefined") {
    try {
      sessionStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), value }));
    } catch {
      // Query data still remains available in memory when storage is blocked.
    }
  }
  return value;
}

export function removeSessionCachePrefix(prefix: string): void {
  if (typeof sessionStorage === "undefined") return;
  for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
    const key = sessionStorage.key(index);
    if (key?.startsWith(prefix)) sessionStorage.removeItem(key);
  }
}

const noop = () => () => {};

/** False during server rendering and the hydration render, true afterwards.
 *  Anything read from browser storage must wait for this so the first client
 *  render matches the server HTML. */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    noop,
    () => true,
    () => false,
  );
}

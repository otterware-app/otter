import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";
import { SIGNED_OUT_MESSAGE } from "../identity/google.ts";
import { OUTLOOK_SIGNED_OUT_MESSAGE } from "../identity/microsoft.ts";
import { backendCache, captureBackend } from "../cache.ts";
import { attempt, evaluate } from "../effects.ts";
import { broadcast } from "../events.ts";
import { commit } from "../writes.ts";
import {
  captureMailbox,
  commitAuthorizationEffect,
  saveGoogleProfileEffect,
  type OAuthProfile,
} from "./account-store.ts";

type Access = { accessToken: string; expiresAt: number };
type Refresh<T> = { tokens: T; idToken?: string | null };
type Pending<T> = { current(): boolean; result: Fiber.Fiber<Refresh<T>, Error> };

const REFRESH_AHEAD_MS = 2 * 60_000;

export function oauthTokens<T extends Access>(
  provider: "gmail" | "outlook",
  storage: {
    read(): Promise<Map<string, T>>;
    /** A rejected atomic write leaves the original file intact, including grants we couldn't read. */
    atomicWrite?: boolean;
    write(tokens: ReadonlyMap<string, T>): Promise<void>;
    refresh(previous: T, assertActive: () => void): Promise<Refresh<T> | null>;
  },
) {
  const state = backendCache(() => ({
    stored: undefined as Map<string, T> | undefined,
    loading: undefined as Fiber.Fiber<void, Error> | undefined,
    writes: Semaphore.makeUnsafe(1),
    refreshes: new WeakMap<T, Pending<T>>(),
  }));
  const signedOut = () =>
    new Error(provider === "gmail" ? SIGNED_OUT_MESSAGE : OUTLOOK_SIGNED_OUT_MESSAGE);

  const load = Effect.fnUntraced(function* () {
    const cache = state();
    if (cache.stored) return;
    if (!cache.loading) {
      const read = attempt(() => storage.read()).pipe(
        Effect.flatMap((tokens) => {
          if (state() !== cache) return Effect.fail(signedOut());
          cache.stored = tokens;
          return Effect.void;
        }),
      );
      const fiber = Effect.runFork(read);
      cache.loading = fiber;
      fiber.addObserver(() => {
        cache.loading = undefined;
      });
      return yield* Fiber.join(fiber);
    }
    yield* Fiber.join(cache.loading);
  });

  // Every mailbox shares one file. Serialize the entire read, seal and write, and expose
  // a new sign-in only once its mailbox metadata has been saved too.
  function replace(
    id: string,
    next: T | undefined,
    assertActive: () => void,
    publish?: Effect.Effect<void, Error>,
  ) {
    const cache = state();
    const host = captureBackend();
    return commit(
      cache.writes.withPermit(
        Effect.gen(function* () {
          yield* evaluate(assertActive);
          yield* load();
          yield* evaluate(assertActive);
          const previous = cache.stored!;
          const updated = new Map(previous);
          if (next) updated.set(id, next);
          else if (!updated.delete(id)) return;
          let written = false;
          const write = yield* Effect.result(
            Effect.gen(function* () {
              yield* attempt(() => storage.write(updated));
              written = true;
              yield* evaluate(assertActive);
              if (publish) {
                yield* publish;
                yield* evaluate(assertActive);
              }
            }),
          );
          if (write._tag === "Failure") {
            if (host() && (written || !storage.atomicWrite))
              yield* attempt(() => storage.write(previous));
            return yield* Effect.fail(write.failure);
          }
          cache.stored = updated;
        }),
      ),
    );
  }

  function save(profile: OAuthProfile, tokens: T, check: (id: string) => void) {
    const id = profile.email;
    const assertActive = () => check(id);
    return Effect.runPromise(
      commitAuthorizationEffect(
        id,
        assertActive,
        Effect.gen(function* () {
          let account = { ...profile, id };
          yield* replace(
            id,
            tokens,
            assertActive,
            provider === "gmail"
              ? Effect.gen(function* () {
                  account = yield* saveGoogleProfileEffect(profile, assertActive);
                })
              : undefined,
          );
          return account;
        }),
      ),
    );
  }

  const access = Effect.fnUntraced(function* (
    id: string,
    force: boolean,
  ): Effect.fn.Return<Refresh<T>, Error> {
    const owner = captureMailbox(id);
    const cache = state();
    yield* load();
    yield* evaluate(owner.assertActive);
    const previous = cache.stored!.get(id);
    if (!previous) return yield* Effect.fail(signedOut());
    const pending = cache.refreshes.get(previous);
    if (pending?.current()) return yield* Fiber.join(pending.result);
    if (!force && previous.expiresAt - REFRESH_AHEAD_MS > Date.now()) return { tokens: previous };

    const assertCurrent = () => {
      owner.assertActive();
      if (cache.stored!.get(id) !== previous) throw signedOut();
    };
    const refresh = Effect.gen(function* () {
      const result = yield* attempt(() => storage.refresh(previous, assertCurrent));
      yield* evaluate(assertCurrent);
      yield* replace(id, result?.tokens, assertCurrent);
      yield* evaluate(owner.assertActive);
      if (!result) {
        broadcast("gmail:accounts-changed");
        return yield* Effect.fail(signedOut());
      }
      return result;
    });
    const result = Effect.runFork(refresh);
    cache.refreshes.set(previous, { current: owner.current, result });
    result.addObserver(() => {
      if (cache.refreshes.get(previous)?.result === result) cache.refreshes.delete(previous);
    });
    return yield* Fiber.join(result);
  });

  return {
    save,
    auth: {
      load: () => Effect.runPromise(load()),
      isSignedIn: (id: string) => state().stored?.has(id) ?? false,
      getAccessToken: (id: string, options?: { forceRefresh?: boolean }) =>
        Effect.runPromise(
          Effect.map(
            access(id, options?.forceRefresh === true),
            (result) => result.tokens.accessToken,
          ),
        ),
      getIdToken: (id: string) =>
        Effect.runPromise(
          Effect.gen(function* () {
            const { idToken } = yield* access(id, true);
            if (!idToken)
              return yield* Effect.fail(
                new Error(
                  provider === "gmail"
                    ? "Google did not return an ID token. Sign in to this account again."
                    : "Microsoft did not return an ID token. Sign in to this mailbox again.",
                ),
              );
            return idToken;
          }),
        ),
      removeTokens: (id: string) =>
        Effect.runPromise(replace(id, undefined, captureMailbox(id).assertActive)),
    },
  };
}

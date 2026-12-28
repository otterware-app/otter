import { OperationFailed, ProviderSignedOut } from "@otter/contracts/failures";
import { forkForBackend } from "../background.ts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";
import { SIGNED_OUT_MESSAGE } from "../identity/google.ts";
import { OUTLOOK_SIGNED_OUT_MESSAGE } from "../identity/microsoft.ts";
import { backendState, captureBackend } from "../scope.ts";
import { evaluate } from "../effects.ts";
import { broadcast } from "../events.ts";
import { commit } from "../writes.ts";
import {
  captureMailbox,
  commitAuthorization,
  saveGoogleProfile,
  type OAuthProfile,
} from "./account-store.ts";

type Access = { accessToken: string; expiresAt: number };
type Refresh<T> = { tokens: T; idToken?: string | null };
type Pending<T> = { current(): boolean; result: Fiber.Fiber<Refresh<T>, Error> };

const REFRESH_AHEAD_MS = 2 * 60_000;

export function oauthTokens<T extends Access>(
  provider: "gmail" | "outlook",
  storage: {
    read(): Effect.Effect<Map<string, T>, Error>;
    /** A rejected atomic write leaves the original file intact, including grants we couldn't read. */
    atomicWrite?: boolean;
    write(tokens: ReadonlyMap<string, T>): Effect.Effect<void, Error>;
    refresh(previous: T, assertActive: () => void): Effect.Effect<Refresh<T> | null, Error>;
  },
) {
  const state = backendState(() => ({
    stored: undefined as Map<string, T> | undefined,
    loading: undefined as Fiber.Fiber<void, Error> | undefined,
    writes: Semaphore.makeUnsafe(1),
    refreshes: new WeakMap<T, Pending<T>>(),
  }));
  const signedOut = () =>
    new ProviderSignedOut({
      message: provider === "gmail" ? SIGNED_OUT_MESSAGE : OUTLOOK_SIGNED_OUT_MESSAGE,
    });

  const load = Effect.fnUntraced(function* () {
    const cache = yield* state;
    if (cache.stored) return;
    if (!cache.loading) {
      const active = captureBackend();
      const read = storage.read().pipe(
        Effect.flatMap((tokens) => {
          if (!active()) return Effect.fail(signedOut());
          cache.stored = tokens;
          return Effect.void;
        }),
      );
      const fiber = yield* forkForBackend(read, { startImmediately: true });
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
  const replace = Effect.fnUntraced(function* (
    id: string,
    next: T | undefined,
    assertActive: () => void,
    publish?: Effect.Effect<void, Error>,
  ) {
    const cache = yield* state;
    const host = captureBackend();
    return yield* commit(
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
              yield* storage.write(updated);
              written = true;
              yield* evaluate(assertActive);
              if (publish) {
                yield* publish;
                yield* evaluate(assertActive);
              }
            }),
          );
          if (write._tag === "Failure") {
            if (host() && (written || !storage.atomicWrite)) yield* storage.write(previous);
            return yield* Effect.fail(write.failure);
          }
          cache.stored = updated;
        }),
      ),
    );
  });

  function save(profile: OAuthProfile, tokens: T, check: (id: string) => void) {
    const id = profile.email;
    const assertActive = () => check(id);
    return commitAuthorization(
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
                account = yield* saveGoogleProfile(profile, assertActive);
              })
            : undefined,
        );
        return account;
      }),
    );
  }

  const access = Effect.fnUntraced(function* (
    id: string,
    force: boolean,
  ): Effect.fn.Return<Refresh<T>, Error> {
    const owner = captureMailbox(id);
    const cache = yield* state;
    yield* load();
    yield* evaluate(owner.assertActive);
    const previous = cache.stored!.get(id);
    if (!previous) return yield* Effect.fail(signedOut());
    const pending = cache.refreshes.get(previous);
    if (pending?.current()) return yield* Fiber.join(pending.result);
    if (!force && previous.expiresAt - REFRESH_AHEAD_MS > (yield* Clock.currentTimeMillis))
      return { tokens: previous };

    const assertCurrent = () => {
      owner.assertActive();
      if (cache.stored!.get(id) !== previous) throw signedOut();
    };
    const refresh = Effect.gen(function* () {
      const result = yield* storage.refresh(previous, assertCurrent);
      yield* evaluate(assertCurrent);
      yield* replace(id, result?.tokens, assertCurrent);
      yield* evaluate(owner.assertActive);
      if (!result) {
        broadcast("gmail:accounts-changed");
        return yield* Effect.fail(signedOut());
      }
      return result;
    });
    const result = yield* forkForBackend(refresh, { startImmediately: true });
    cache.refreshes.set(previous, { current: owner.current, result });
    result.addObserver(() => {
      if (cache.refreshes.get(previous)?.result === result) cache.refreshes.delete(previous);
    });
    return yield* Fiber.join(result);
  });

  return {
    save,
    auth: {
      load,
      isSignedIn: (id: string) => state.current().stored?.has(id) ?? false,
      getAccessToken: (id: string, options?: { forceRefresh?: boolean }) =>
        Effect.map(
          access(id, options?.forceRefresh === true),
          (result) => result.tokens.accessToken,
        ),
      getIdToken: (id: string) =>
        Effect.gen(function* () {
          const { idToken } = yield* access(id, true);
          if (!idToken)
            return yield* Effect.fail(
              new OperationFailed({
                message:
                  provider === "gmail"
                    ? "Google did not return an ID token. Sign in to this account again."
                    : "Microsoft did not return an ID token. Sign in to this mailbox again.",
                reason: "no_id_token",
              }),
            );
          return idToken;
        }),
      removeTokens: (id: string) =>
        Effect.suspend(() => replace(id, undefined, captureMailbox(id).assertActive)),
    },
  };
}

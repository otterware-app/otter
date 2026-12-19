import * as Semaphore from "effect/Semaphore";
import { SIGNED_OUT_MESSAGE } from "../identity/google.ts";
import { OUTLOOK_SIGNED_OUT_MESSAGE } from "../identity/microsoft.ts";
import { backendCache, captureBackend } from "../cache.ts";
import { attempt } from "../effects.ts";
import { broadcast } from "../events.ts";
import { runCommit } from "../writes.ts";
import {
  captureMailbox,
  commitAuthorization,
  saveGoogleProfile,
  type OAuthProfile,
} from "./account-store.ts";

type Access = { accessToken: string; expiresAt: number };
type Refresh<T> = { tokens: T; idToken?: string | null };
type Pending<T> = { current(): boolean; result: Promise<Refresh<T>> };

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
    loading: undefined as Promise<void> | undefined,
    writes: Semaphore.makeUnsafe(1),
    refreshes: new WeakMap<T, Pending<T>>(),
  }));
  const signedOut = () =>
    new Error(provider === "gmail" ? SIGNED_OUT_MESSAGE : OUTLOOK_SIGNED_OUT_MESSAGE);

  async function load() {
    const cache = state();
    if (cache.stored) return;
    cache.loading ??= storage
      .read()
      .then((tokens) => {
        if (state() !== cache) throw signedOut();
        cache.stored = tokens;
      })
      .finally(() => {
        cache.loading = undefined;
      });
    await cache.loading;
  }

  // Every mailbox shares one file. Serialize the entire read, seal and write, and expose
  // a new sign-in only once its mailbox metadata has been saved too.
  function replace(
    id: string,
    next: T | undefined,
    assertActive: () => void,
    publish?: () => Promise<void>,
  ) {
    const cache = state();
    const host = captureBackend();
    return runCommit(
      cache.writes.withPermit(
        attempt(async () => {
          assertActive();
          await load();
          assertActive();
          const previous = cache.stored!;
          const updated = new Map(previous);
          if (next) updated.set(id, next);
          else if (!updated.delete(id)) return;
          let written = false;
          try {
            await storage.write(updated);
            written = true;
            assertActive();
            if (publish) {
              await publish();
              assertActive();
            }
          } catch (error) {
            if (host() && (written || !storage.atomicWrite)) await storage.write(previous);
            throw error;
          }
          cache.stored = updated;
        }),
      ),
    );
  }

  async function save(profile: OAuthProfile, tokens: T, check: (id: string) => void) {
    const id = profile.email;
    const assertActive = () => check(id);
    return commitAuthorization(id, assertActive, async () => {
      let account = { ...profile, id };
      await replace(
        id,
        tokens,
        assertActive,
        provider === "gmail"
          ? async () => {
              account = await saveGoogleProfile(profile, assertActive);
            }
          : undefined,
      );
      return account;
    });
  }

  async function access(id: string, force: boolean): Promise<Refresh<T>> {
    const owner = captureMailbox(id);
    const cache = state();
    await load();
    owner.assertActive();
    const previous = cache.stored!.get(id);
    if (!previous) throw signedOut();
    const pending = cache.refreshes.get(previous);
    if (pending?.current()) return pending.result;
    if (!force && previous.expiresAt - REFRESH_AHEAD_MS > Date.now()) return { tokens: previous };

    const assertCurrent = () => {
      owner.assertActive();
      if (cache.stored!.get(id) !== previous) throw signedOut();
    };
    const refresh = async () => {
      const result = await storage.refresh(previous, assertCurrent);
      assertCurrent();
      await replace(id, result?.tokens, assertCurrent);
      owner.assertActive();
      if (!result) {
        broadcast("gmail:accounts-changed");
        throw signedOut();
      }
      return result;
    };
    const result = refresh().finally(() => {
      if (cache.refreshes.get(previous)?.result === result) cache.refreshes.delete(previous);
    });
    cache.refreshes.set(previous, { current: owner.current, result });
    return result;
  }

  return {
    save,
    auth: {
      load,
      isSignedIn: (id: string) => state().stored?.has(id) ?? false,
      async getAccessToken(id: string, options?: { forceRefresh?: boolean }) {
        return (await access(id, options?.forceRefresh === true)).tokens.accessToken;
      },
      async getIdToken(id: string) {
        const { idToken } = await access(id, true);
        if (!idToken)
          throw new Error(
            provider === "gmail"
              ? "Google did not return an ID token. Sign in to this account again."
              : "Microsoft did not return an ID token. Sign in to this mailbox again.",
          );
        return idToken;
      },
      removeTokens: (id: string) => replace(id, undefined, captureMailbox(id).assertActive),
    },
  };
}

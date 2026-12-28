import {
  assertSharedMailGranted,
  outlookScopes,
  type ResourceKind,
  type SharedMailAccess,
} from "@otter/contracts";
import {
  MailboxRejected,
  OperationFailed,
  ProviderSignedOut,
  SignInCancelledError,
  withCause,
} from "@otter/contracts/failures";
import { backendState } from "@otter/runtime/scope";
import * as accountStore from "@otter/runtime/connections/account-store";
import { providerFailure } from "@otter/runtime/connections/provider-failure";
import { attempt, evaluate } from "@otter/runtime/effects";
import { broadcast } from "@otter/runtime/events";
import { SIGNED_OUT_MESSAGE } from "@otter/runtime/identity/google";
import { OUTLOOK_SIGNED_OUT_MESSAGE } from "@otter/runtime/identity/microsoft";
import type { GoogleAuth, MicrosoftAuth } from "@otter/runtime/platform";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { native, type MailOAuthProvider } from "./native.ts";

/** iOS says only in its message what stopped a refresh. */
function refreshFailure(error: Error) {
  const failure = providerFailure(error);
  if (failure._tag !== "OperationFailed") return failure;
  return withCause(
    new OperationFailed({ message: failure.message, reason: "sign_in_refresh" }),
    error,
  );
}

type Refresh = { current(): boolean; result: Fiber.Fiber<string | null, Error> };

function signIn<A>(request: (signal: AbortSignal) => Promise<A | null>) {
  return attempt(request).pipe(
    Effect.onInterrupt(() => Effect.promise(() => native.cancelGoogleSignIn())),
    Effect.flatMap((result) => (result ? Effect.succeed(result) : new SignInCancelledError())),
  );
}

export const signInForIdToken = () => signIn(() => native.googleIdToken());

function mailboxAuth(provider: MailOAuthProvider, signedOutMessage: string) {
  const state = backendState(() => ({
    signIns: new Map<string, symbol>(),
    forcedRefreshes: new Map<symbol, Refresh>(),
  }));
  const signedOut = () => new ProviderSignedOut({ message: signedOutMessage });

  const refreshAccessToken = Effect.fnUntraced(function* (
    key: string,
    grant: symbol,
    current: () => boolean,
  ) {
    const { forcedRefreshes } = yield* state;
    const pending = forcedRefreshes.get(grant);
    if (pending?.current()) return yield* Fiber.join(pending.result);
    const result = yield* Effect.forkDetach(
      attempt(() => native.mailToken(provider, key, false, true)).pipe(
        Effect.mapError(refreshFailure),
      ),
      { startImmediately: true },
    );
    forcedRefreshes.set(grant, { current, result });
    result.addObserver(() => {
      if (forcedRefreshes.get(grant)?.result === result) forcedRefreshes.delete(grant);
    });
    return yield* Fiber.join(result);
  });

  const token = Effect.fnUntraced(function* (accountId: string, id: boolean, force = false) {
    const key = accountId.toLowerCase();
    const owner = accountStore.captureMailbox(key);
    const { signIns } = yield* state;
    const grant = signIns.get(key);
    if (!grant) return yield* signedOut();
    const value = yield* force
      ? refreshAccessToken(key, grant, owner.current)
      : attempt(() => native.mailToken(provider, key, id, false)).pipe(
          Effect.mapError(refreshFailure),
        );
    yield* evaluate(owner.assertActive);
    if (signIns.get(key) !== grant) return yield* signedOut();
    if (value) return value;
    signIns.delete(key);
    broadcast("gmail:accounts-changed");
    return yield* signedOut();
  });

  const addAccount = Effect.fnUntraced(function* (
    loginHint?: string,
    services?: ResourceKind[],
    sharedMail?: SharedMailAccess,
  ) {
    const hint = loginHint?.trim() || null;
    const check = accountStore.captureAuthorization(hint ?? undefined);
    const { signIns } = yield* state;
    const staged = native.prepareMailSignIn && native.commitMailSignIn && native.finishMailSignIn;
    if (sharedMail && !staged)
      return yield* new OperationFailed({ message: "Update Otter Mail to add shared mailboxes." });
    const scopes = provider === "outlook" ? outlookScopes(services, sharedMail) : null;
    const profile = yield* staged
      ? signIn(async (signal) => {
          const grant = await native.prepareMailSignIn!(provider, hint, scopes);
          if (grant && signal.aborted) await native.finishMailSignIn!(grant.ticket, false);
          return grant;
        })
      : signIn(() => native.mailSignIn(provider, hint));
    const { email, name, picture } = profile;
    const assertActive = () => check(email);
    const ticket =
      "ticket" in profile && typeof profile.ticket === "string" ? profile.ticket : undefined;
    let settled = false;
    const finish = (keep: boolean) => {
      if (!ticket || settled) return Effect.void;
      settled = true;
      return attempt(() => native.finishMailSignIn!(ticket, keep));
    };
    const save = Effect.gen(function* () {
      const existing = yield* accountStore.getAccount(email);
      yield* evaluate(assertActive);
      if (existing && (existing.sharedVia || (existing.provider ?? "gmail") !== provider)) {
        if (!ticket) yield* attempt(() => native.mailForget(provider, email));
        return yield* new MailboxRejected({
          message: `${email} is already added.`,
          reason: "duplicate",
        });
      }
      if (ticket) yield* attempt(() => native.commitMailSignIn!(ticket));
      yield* evaluate(assertActive);
      const account =
        provider === "gmail"
          ? yield* accountStore.saveGoogleProfile({ email, name, picture }, assertActive)
          : { id: email, email, name };
      yield* evaluate(assertActive);
      yield* finish(true);
      yield* evaluate(assertActive);
      signIns.set(email, Symbol());
      return account;
    }).pipe(Effect.onExit(() => finish(false)));
    return yield* evaluate(() => assertSharedMailGranted(sharedMail, profile.scope)).pipe(
      Effect.andThen(() => accountStore.commitAuthorization(email, assertActive, save)),
      Effect.onExit(() => finish(false)),
      Effect.uninterruptible,
    );
  });

  return {
    load: Effect.fnUntraced(function* () {
      const cache = yield* state;
      const addresses = yield* attempt(() => native.mailSignedInAddresses(provider));
      if ((yield* state) !== cache) return;
      for (const email of addresses) cache.signIns.set(email, Symbol());
    }),
    addAccount,
    cancelSignIn: () => void native.cancelGoogleSignIn(),
    isSignedIn: (accountId: string) => state.current().signIns.has(accountId.toLowerCase()),
    getAccessToken: (accountId: string, options?: { forceRefresh?: boolean }) =>
      token(accountId, false, options?.forceRefresh),
    getIdToken: (accountId: string) => token(accountId, true),
    removeTokens: Effect.fnUntraced(function* (accountId: string) {
      const key = accountId.toLowerCase();
      const owner = accountStore.captureMailbox(key);
      const { signIns } = yield* state;
      const previous = signIns.get(key);
      yield* attempt(() => native.mailForget(provider, key));
      yield* evaluate(owner.assertActive);
      if (signIns.get(key) === previous) signIns.delete(key);
    }),
  };
}

export function mailGoogleAuth(): GoogleAuth {
  const auth = mailboxAuth("gmail", SIGNED_OUT_MESSAGE);
  return {
    ...auth,
    signInForIdToken,
    addAccount: (loginHint) =>
      Effect.map(auth.addAccount(loginHint), (account) => ({ ...account, granted: ["mail"] })),
  };
}

export function mailMicrosoftAuth(): MicrosoftAuth {
  const auth = mailboxAuth("outlook", OUTLOOK_SIGNED_OUT_MESSAGE);
  return {
    ...auth,
    addAccount: (loginHint, services, _origin, sharedMail) =>
      Effect.map(auth.addAccount(loginHint, services, sharedMail), (account) => ({
        ...account,
        sharedMail,
      })),
    available: () => Effect.succeed(true),
  };
}

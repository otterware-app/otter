import {
  assertSharedMailGranted,
  outlookScopes,
  type ResourceKind,
  type SharedMailAccess,
} from "@otter/contracts";
import { backendCache } from "@otter/runtime/cache";
import * as accountStore from "@otter/runtime/connections/account-store";
import { broadcast } from "@otter/runtime/events";
import { SIGNED_OUT_MESSAGE, SignInCancelledError } from "@otter/runtime/identity/google";
import { OUTLOOK_SIGNED_OUT_MESSAGE } from "@otter/runtime/identity/microsoft";
import type { GoogleAuth, MicrosoftAuth } from "@otter/runtime/platform";

import { native, type MailOAuthProvider } from "./native.ts";

type Refresh = { current(): boolean; result: Promise<string | null> };

function mailboxAuth(provider: MailOAuthProvider, signedOutMessage: string) {
  const state = backendCache(() => ({
    signIns: new Map<string, symbol>(),
    forcedRefreshes: new Map<symbol, Refresh>(),
  }));

  function refreshAccessToken(key: string, signIn: symbol, current: () => boolean) {
    const { forcedRefreshes } = state();
    const pending = forcedRefreshes.get(signIn);
    if (pending?.current()) return pending.result;
    const result = native.mailToken(provider, key, false, true).finally(() => {
      if (forcedRefreshes.get(signIn)?.result === result) forcedRefreshes.delete(signIn);
    });
    forcedRefreshes.set(signIn, { current, result });
    return result;
  }

  async function token(accountId: string, id: boolean, force = false): Promise<string> {
    const key = accountId.toLowerCase();
    const owner = accountStore.captureMailbox(key);
    const { signIns } = state();
    const signIn = signIns.get(key);
    if (!signIn) throw new Error(signedOutMessage);
    const value = await (force
      ? refreshAccessToken(key, signIn, owner.current)
      : native.mailToken(provider, key, id, false));
    owner.assertActive();
    if (signIns.get(key) !== signIn) throw new Error(signedOutMessage);
    if (value) return value;
    signIns.delete(key);
    broadcast("gmail:accounts-changed");
    throw new Error(signedOutMessage);
  }

  async function addAccount(
    loginHint?: string,
    services?: ResourceKind[],
    sharedMail?: SharedMailAccess,
  ) {
    const hint = loginHint?.trim() || null;
    const check = accountStore.captureAuthorization(hint ?? undefined);
    const { signIns } = state();
    const staged = native.prepareMailSignIn && native.commitMailSignIn && native.finishMailSignIn;
    if (sharedMail && !staged) throw new Error("Update Otter Mail to add shared mailboxes.");
    const scopes = provider === "outlook" ? outlookScopes(services, sharedMail) : null;
    const profile = staged
      ? await native.prepareMailSignIn!(provider, hint, scopes)
      : await native.mailSignIn(provider, hint);
    if (!profile) throw new SignInCancelledError();
    const { email, name, picture } = profile;
    const ticket =
      "ticket" in profile && typeof profile.ticket === "string" ? profile.ticket : undefined;
    const assertActive = () => check(email);
    let settled = false;
    const finish = async (keep: boolean) => {
      if (!ticket || settled) return;
      settled = true;
      await native.finishMailSignIn!(ticket, keep);
    };
    try {
      assertSharedMailGranted(sharedMail, profile.scope);
      return await accountStore.commitAuthorization(email, assertActive, async () => {
        try {
          const existing = await accountStore.getAccount(email);
          assertActive();
          if (existing && (existing.sharedVia || (existing.provider ?? "gmail") !== provider)) {
            if (!ticket) await native.mailForget(provider, email);
            throw new Error(`${email} is already added.`);
          }
          if (ticket) await native.commitMailSignIn!(ticket);
          assertActive();
          const account =
            provider === "gmail"
              ? await accountStore.saveGoogleProfile({ email, name, picture }, assertActive)
              : { id: email, email, name };
          assertActive();
          await finish(true);
          assertActive();
          signIns.set(email, Symbol());
          return account;
        } catch (error) {
          await finish(false);
          throw error;
        }
      });
    } finally {
      await finish(false);
    }
  }

  return {
    async load() {
      const cache = state();
      const addresses = await native.mailSignedInAddresses(provider);
      if (state() !== cache) return;
      for (const email of addresses) cache.signIns.set(email, Symbol());
    },
    addAccount,
    cancelSignIn: () => void native.cancelGoogleSignIn(),
    isSignedIn: (accountId: string) => state().signIns.has(accountId.toLowerCase()),
    getAccessToken: (accountId: string, options?: { forceRefresh?: boolean }) =>
      token(accountId, false, options?.forceRefresh),
    getIdToken: (accountId: string) => token(accountId, true),
    async removeTokens(accountId: string) {
      const key = accountId.toLowerCase();
      const owner = accountStore.captureMailbox(key);
      const { signIns } = state();
      const previous = signIns.get(key);
      await native.mailForget(provider, key);
      owner.assertActive();
      if (signIns.get(key) === previous) signIns.delete(key);
    },
  };
}

export function mailGoogleAuth(): GoogleAuth {
  const auth = mailboxAuth("gmail", SIGNED_OUT_MESSAGE);
  return {
    ...auth,
    async signInForIdToken() {
      const token = await native.googleIdToken();
      if (!token) throw new SignInCancelledError();
      return token;
    },
    async addAccount(loginHint) {
      const account = await auth.addAccount(loginHint);
      // MailAuth.swift asks Google only for mail, and fails a sign-in that didn't allow it.
      return { ...account, granted: ["mail"] };
    },
  };
}

export function mailMicrosoftAuth(): MicrosoftAuth {
  const auth = mailboxAuth("outlook", OUTLOOK_SIGNED_OUT_MESSAGE);
  return {
    ...auth,
    async addAccount(loginHint, services, _origin, sharedMail) {
      const account = await auth.addAccount(loginHint, services, sharedMail);
      return { ...account, sharedMail };
    },
    available: async () => true,
  };
}

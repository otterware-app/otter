import * as Effect from "effect/Effect";
import type { ResourceKind, SharedMailAccess } from "@otter/contracts";
import type { DemoGmailMailbox, DemoOutlookMailbox } from "@otter/contracts/demo";
import type { MeResponse, OutlookSignInResult, OutlookTokenResponse } from "@otter/contracts/relay";
import {
  captureAuthorization,
  backendCache,
  oauthTokens,
  SignInCancelledError,
  type GoogleAuth,
  type MicrosoftAuth,
  type Platform,
} from "@otter/core";

import type { Page } from "./platform";
import { SIGN_IN_CANCELLED, type GoogleSignInResult } from "./protocol";

type Stored = { sealed: string; accessToken: string; expiresAt: number };
type SignIn = GoogleSignInResult | OutlookSignInResult;
type MailOAuthHost = { relayUrl: string; page: Page; files: Platform["files"] };

function webMailOAuth(provider: "gmail" | "outlook", { relayUrl, page, files }: MailOAuthHost) {
  const issuer = provider === "gmail" ? "Google" : "Microsoft";
  const file = issuer.toLowerCase() + "-tokens.json";
  const store = oauthTokens<Stored>(provider, {
    async read() {
      const bytes = await files.read(file);
      return new Map<string, Stored>(
        bytes ? Object.entries(JSON.parse(new TextDecoder().decode(bytes))) : [],
      );
    },
    write: (entries) => files.write(file, JSON.stringify(Object.fromEntries(entries))),
    async refresh(stored) {
      const response = await fetch(`${relayUrl}/v1/${provider}/token`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sealed: stored.sealed }),
      });
      if (response.status === 410) return null;
      if (!response.ok)
        throw new Error(`Couldn't refresh the ${issuer} sign-in (${response.status}).`);
      const body = (await response.json()) as
        | OutlookTokenResponse
        | Omit<OutlookTokenResponse, "sealed">;
      const sealed =
        provider === "gmail" ? stored.sealed : "sealed" in body ? body.sealed : undefined;
      if (!sealed) throw new Error("Microsoft did not return a refresh token.");
      return {
        tokens: {
          // Microsoft rotates the refresh token. Google keeps the original seal.
          sealed,
          accessToken: body.accessToken,
          expiresAt: Date.now() + body.expiresIn * 1000,
        },
        idToken: body.idToken,
      };
    },
  });

  async function keep(result: SignIn, check: (id: string) => void) {
    const account = await Effect.runPromise(
      store.save(
        {
          email: result.email,
          name: result.name,
          picture: "picture" in result ? (result.picture ?? undefined) : undefined,
        },
        {
          sealed: result.sealed,
          accessToken: result.accessToken,
          expiresAt: Date.now() + result.expiresIn * 1000,
        },
        check,
      ),
    );
    return {
      ...account,
      granted: result.granted,
      ...("sharedMail" in result && { sharedMail: result.sharedMail }),
    };
  }

  return {
    ...store.auth,
    async addAccount(
      loginHint?: string,
      services?: ResourceKind[],
      origin?: number,
      sharedMail?: SharedMailAccess,
    ) {
      const check = captureAuthorization(loginHint);
      const result = await page
        .request(
          provider === "gmail" ? "googleSignIn" : "outlookSignIn",
          { loginHint, services, ...(sharedMail && { sharedMail }) },
          origin,
        )
        .catch((err: unknown) => {
          throw err instanceof Error && err.message === SIGN_IN_CANCELLED
            ? new SignInCancelledError()
            : err;
        });
      if (sharedMail && loginHint && result.email !== loginHint.toLowerCase())
        throw new Error(`Choose ${loginHint} when signing in.`);
      return keep(result, check);
    },

    // The local relay seals the demo mailbox's saved sign-in, as the popup would.
    async addDemoAccount(mailbox: DemoGmailMailbox | DemoOutlookMailbox) {
      const check = captureAuthorization(mailbox.email);
      const refreshToken = mailbox.refreshTokens.web;
      if (!refreshToken) {
        throw new Error(`${mailbox.email} has no web sign-in yet: run \`pnpm dev:demo --login\`.`);
      }
      const response = await fetch(`${relayUrl}/v1/dev/${provider}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken }),
      });
      if (!response.ok) throw new Error(`The relay couldn't sign it in (${response.status}).`);
      return keep((await response.json()) as SignIn, check);
    },
    // The page closes the popup on cancellation, which rejects addAccount.
    cancelSignIn() {},
  };
}

export function webGoogleAuth(host: MailOAuthHost): GoogleAuth {
  return webMailOAuth("gmail", host);
}

export function webMicrosoftAuth(host: MailOAuthHost): MicrosoftAuth {
  const state = backendCache<{ available?: Promise<boolean> }>(() => ({}));
  return {
    ...webMailOAuth("outlook", host),
    available() {
      const cache = state();
      cache.available ??= fetch(`${host.relayUrl}/v1/me`, { credentials: "include" })
        .then(async (response) => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return ((await response.json()) as MeResponse).outlook === true;
        })
        .catch(() => {
          cache.available = undefined;
          return false;
        });
      return cache.available;
    },
  };
}

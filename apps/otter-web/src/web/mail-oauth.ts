import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import { ProviderSignedOut, OperationFailed } from "@otter/contracts/failures";
import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import type { ResourceKind, SharedMailAccess } from "@otter/contracts";
import type { DemoGmailMailbox, DemoOutlookMailbox } from "@otter/contracts/demo";
import type { OutlookSignInResult } from "@otter/contracts/relay";
import {
  requestFailure,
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

const cancelled = S.is(S.Struct({ message: S.Literal(SIGN_IN_CANCELLED) }));

const storedToken = S.StructWithRest(
  S.Struct({ sealed: S.String, accessToken: S.String, expiresAt: S.Finite }),
  [S.Record(recordKey, S.Unknown)],
);
type Stored = typeof storedToken.Type;
const readTokens = S.decodeUnknownSync(S.fromJsonString(S.Record(recordKey, S.Unknown)));
const isStored = S.is(storedToken);
const tokenFields = { accessToken: S.String, expiresIn: S.Finite };
const readRefresh = S.decodeUnknownEffect(
  S.Struct({
    ...tokenFields,
    idToken: S.optional(S.NullOr(S.String)),
    sealed: S.optional(S.NullOr(S.String)),
  }),
);
const readSignIn = S.decodeUnknownSync(
  S.Struct({
    ...tokenFields,
    email: S.String,
    name: S.String,
    sealed: S.String,
    picture: S.optional(S.NullOr(S.String)),
    sharedMail: S.optional(S.Literals(["address", "directory"])),
    granted: S.optional(S.mutable(S.Array(S.Literals(["mail", "calendar"])))),
  }),
);
const readAvailability = S.decodeUnknownSync(S.Struct({ outlook: S.optional(S.Unknown) }));
type SignIn = GoogleSignInResult | OutlookSignInResult;
type MailOAuthHost = { relayUrl: string; page: Page; files: Platform["files"] };

function webMailOAuth(provider: "gmail" | "outlook", { relayUrl, page, files }: MailOAuthHost) {
  const issuer = provider === "gmail" ? "Google" : "Microsoft";
  const file = issuer.toLowerCase() + "-tokens.json";
  const refresh = Effect.fnUntraced(function* (stored: Stored) {
    const response = yield* attempt((signal) =>
      fetch(`${relayUrl}/v1/${provider}/token`, {
        signal,
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sealed: stored.sealed }),
      }),
    ).pipe(Effect.mapError(requestFailure));
    if (response.status === 410)
      return yield* new ProviderSignedOut({ message: `${issuer} sign-in expired.`, status: 410 });
    if (!response.ok)
      return yield* Effect.fail(
        new OperationFailed({
          message: `Couldn't refresh the ${issuer} sign-in (${response.status}).`,
        }),
      );
    const body = yield* attempt(() => response.json()).pipe(
      Effect.flatMap(readRefresh),
      Effect.mapError(requestFailure),
    );
    // Microsoft rotates the refresh token. Google keeps the original seal.
    const sealed = provider === "gmail" ? stored.sealed : body.sealed;
    if (!sealed)
      return yield* Effect.fail(
        new OperationFailed({ message: "Microsoft did not return a refresh token." }),
      );
    return {
      tokens: {
        ...stored,
        sealed,
        accessToken: body.accessToken,
        expiresAt: Date.now() + body.expiresIn * 1000,
      },
      idToken: body.idToken,
    };
  });
  const extras = backendCache(() => new Map<string, unknown>());
  const store = oauthTokens<Stored>(provider, {
    async read() {
      const unreadable = extras();
      const bytes = await files.read(file);
      const tokens = new Map<string, Stored>();
      if (bytes)
        for (const [id, value] of Object.entries(readTokens(new TextDecoder().decode(bytes)))) {
          if (isStored(value)) tokens.set(id, value);
          else unreadable.set(id, value);
        }
      return tokens;
    },
    async write(entries) {
      const unreadable = extras();
      await files.write(file, JSON.stringify(Object.fromEntries([...unreadable, ...entries])));
      for (const id of entries.keys()) unreadable.delete(id);
    },
    refresh: (stored) =>
      Effect.runPromise(
        refresh(stored).pipe(Effect.catchTag("ProviderSignedOut", () => Effect.succeed(null))),
      ),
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
          throw cancelled(err) ? new SignInCancelledError() : err;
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
      return keep(readSignIn(await response.json()), check);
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
          return readAvailability(await response.json()).outlook === true;
        })
        .catch(() => {
          cache.available = undefined;
          return false;
        });
      return cache.available;
    },
  };
}

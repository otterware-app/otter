import * as Effect from "effect/Effect";
import { attempt, evaluate } from "@otter/shared/effects";
import {
  MICROSOFT_AUTHORITY,
  OUTLOOK_SCOPES,
  grantedServices,
  assertSharedMailGranted,
  outlookScopes,
  type ResourceKind,
  type SharedMailAccess,
} from "@otter/contracts";
import type { DemoOutlookMailbox } from "@otter/contracts/demo";
import {
  captureAuthorization,
  GRAPH_ME_URL,
  SignInCancelledError,
  SignInTimedOutError,
  signInFromMe,
  type MicrosoftAuth,
  type MicrosoftSignIn,
} from "@otter/core";

import { z } from "zod";
import {
  oauthFile,
  storedTokens,
  tokenResponse,
  tokenFailure,
  SignInExpired,
} from "./oauth-file.ts";
import { loopbackSignIn } from "./loopback-sign-in.ts";

declare const __MICROSOFT_CLIENT_ID__: string;

const AUTHORIZE_URL = `${MICROSOFT_AUTHORITY}/authorize`;
const TOKEN_URL = `${MICROSOFT_AUTHORITY}/token`;

function clientId(): string {
  return process.env.OTTER_MICROSOFT_CLIENT_ID?.trim() || __MICROSOFT_CLIENT_ID__;
}

function requireClientId(): string {
  const id = clientId();
  if (!id) {
    throw new Error(
      "This build has no Microsoft OAuth client. Set OTTER_MICROSOFT_CLIENT_ID (see .env.example).",
    );
  }
  return id;
}

const schema = storedTokens;
type StoredTokens = z.infer<typeof schema>;
type TokenResponse = z.infer<typeof tokenResponse>;

const tokenRequest = Effect.fnUntraced(function* (
  params: Record<string, string>,
  scope = OUTLOOK_SCOPES.join(" "),
): Effect.fn.Return<TokenResponse, Error | SignInExpired> {
  const response = yield* attempt((signal) =>
    fetch(TOKEN_URL, {
      signal,
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: requireClientId(), scope, ...params }),
    }),
  );
  const body: unknown = yield* attempt(() => response.json()).pipe(
    Effect.orElseSucceed(() => ({})),
  );
  const json = tokenFailure.parse(body);
  if (!response.ok || json.error) {
    const detail = json.error_description || json.error || `HTTP ${response.status}`;
    if (json.error === "invalid_grant" || json.error === "interaction_required") {
      return yield* Effect.fail(new SignInExpired({ message: detail }));
    }
    return yield* Effect.fail(new Error(`Microsoft token request failed: ${detail}`));
  }
  return yield* evaluate(() => tokenResponse.parse(body));
});

function toStored(
  response: TokenResponse,
  previousRefreshToken?: string,
  scope?: string,
): StoredTokens {
  const refreshToken = response.refresh_token ?? previousRefreshToken;
  if (!refreshToken) {
    throw new Error("Microsoft did not return a refresh token. Sign in to this mailbox again.");
  }
  return {
    accessToken: response.access_token,
    refreshToken,
    expiresAt: Date.now() + (response.expires_in ?? 3600) * 1000,
    ...(scope ? { scope } : {}),
  };
}

const { authorize, cancelSignIn } = loopbackSignIn("Microsoft", AUTHORIZE_URL);

const addAccount = Effect.fnUntraced(function* (
  loginHint?: string,
  services?: ResourceKind[],
  _origin?: number,
  sharedMail?: SharedMailAccess,
): Effect.fn.Return<MicrosoftSignIn, Error> {
  const check = captureAuthorization(loginHint);
  const scope = outlookScopes(services, sharedMail).join(" ");
  const { tokens, granted } = yield* Effect.gen(function* () {
    const { code, redirectUri, verifier } = yield* authorize(
      evaluate(() => ({
        client_id: requireClientId(),
        response_mode: "query",
        scope,
        prompt: "select_account",
        ...(loginHint ? { login_hint: loginHint } : {}),
      })),
    );
    yield* evaluate(check);
    const response = yield* tokenRequest(
      {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      },
      scope,
    );
    const granted = grantedServices(response.scope);
    yield* evaluate(() => assertSharedMailGranted(sharedMail, response.scope));
    return { tokens: yield* evaluate(() => toStored(response, undefined, scope)), granted };
  }).pipe(
    Effect.mapError((err) =>
      err instanceof SignInCancelledError || err instanceof SignInTimedOutError
        ? err
        : new Error(`Microsoft sign-in failed: ${String(err)}`, { cause: err }),
    ),
  );
  return {
    ...(yield* keepSignIn(tokens, check, sharedMail ? loginHint : undefined)),
    granted,
    sharedMail,
  };
});

const addDemoAccount = Effect.fnUntraced(function* (
  mailbox: DemoOutlookMailbox,
): Effect.fn.Return<MicrosoftSignIn, Error> {
  const check = captureAuthorization(mailbox.email);
  const refreshToken = mailbox.refreshTokens.desktop;
  if (!refreshToken) {
    return yield* Effect.fail(
      new Error(
        `${mailbox.email} has no Mac app sign-in yet: run \`pnpm dev:desktop:demo --login\`.`,
      ),
    );
  }
  const response = yield* tokenRequest({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
  return yield* keepSignIn(yield* evaluate(() => toStored(response, refreshToken)), check);
});

const keepSignIn = Effect.fnUntraced(function* (
  tokens: StoredTokens,
  check: (id?: string) => void,
  expectedEmail?: string,
): Effect.fn.Return<MicrosoftSignIn, Error> {
  yield* evaluate(check);
  const response = yield* attempt((signal) =>
    fetch(GRAPH_ME_URL, { signal, headers: { Authorization: `Bearer ${tokens.accessToken}` } }),
  );
  if (!response.ok) {
    return yield* Effect.fail(
      new Error(`Couldn't ask Microsoft who signed in (${response.status}).`),
    );
  }
  const body: unknown = yield* attempt(() => response.json());
  const signIn = yield* evaluate(() =>
    signInFromMe(
      z
        .object({
          mail: z.string().optional().catch(undefined),
          userPrincipalName: z.string().optional().catch(undefined),
          displayName: z.string().optional().catch(undefined),
        })
        .parse(body),
    ),
  );

  if (expectedEmail && signIn.email !== expectedEmail.toLowerCase())
    return yield* Effect.fail(new Error(`Choose ${expectedEmail} when signing in.`));
  yield* attempt(() => store.save(signIn, tokens, check));
  return signIn;
});

const store = oauthFile<StoredTokens>("outlook", {
  schema,
  refresh: (stored) =>
    Effect.runPromise(
      Effect.gen(function* (): Effect.fn.Return<
        { tokens: StoredTokens; idToken?: string },
        Error | SignInExpired
      > {
        const response = yield* tokenRequest(
          { grant_type: "refresh_token", refresh_token: stored.refreshToken ?? "" },
          stored.scope ?? undefined,
        );
        return {
          tokens: {
            ...stored,
            ...(yield* evaluate(() =>
              toStored(response, stored.refreshToken ?? undefined, stored.scope ?? undefined),
            )),
          },
          idToken: response.id_token,
        };
      }).pipe(Effect.catchTag("SignInExpired", () => Effect.succeed(null))),
    ),
});

export const microsoftAuth: MicrosoftAuth = {
  ...store.auth,
  available: async () => clientId() !== "",
  addAccount: (...args) => Effect.runPromise(addAccount(...args)),
  addDemoAccount: (mailbox) => Effect.runPromise(addDemoAccount(mailbox)),
  cancelSignIn,
};

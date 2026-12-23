import * as Clock from "effect/Clock";
import { HttpClientRequest, HttpClientResponse } from "effect/http";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { evaluate } from "@otter/shared/effects";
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
  UserError,
  httpCause,
  GRAPH_ME_URL,
  signInFromMe,
  type MicrosoftAuth,
  type MicrosoftSignIn,
} from "@otter/core";

import {
  oauthFile,
  storedTokens,
  optionalText,
  oauthClient,
  postTokenForm,
  type TokenResponse,
  SignInExpired,
} from "./oauth-file.ts";
import { authorizationFailure, loopbackSignIn } from "./loopback-sign-in.ts";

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

const userProfile = S.Struct({
  mail: optionalText,
  userPrincipalName: optionalText,
  displayName: optionalText,
});
const readProfile = HttpClientResponse.schemaBodyJson(userProfile);
const schema = storedTokens;
type StoredTokens = typeof schema.Type;

const tokenRequest = Effect.fnUntraced(function* (
  params: Record<string, string>,
  scope = OUTLOOK_SCOPES.join(" "),
) {
  const id = yield* evaluate(requireClientId);
  return yield* postTokenForm(
    TOKEN_URL,
    { client_id: id, scope, ...params },
    ({ code, detail }) => {
      if (code === "invalid_grant" || code === "interaction_required")
        return new SignInExpired({ message: detail });
      return new UserError(`Microsoft token request failed: ${detail}`);
    },
  );
});

const toStored = Effect.fnUntraced(function* (
  response: TokenResponse,
  previousRefreshToken?: string,
  scope?: string,
): Effect.fn.Return<StoredTokens, Error> {
  const refreshToken = response.refresh_token ?? previousRefreshToken;
  if (!refreshToken) {
    return yield* Effect.fail(
      new Error("Microsoft did not return a refresh token. Sign in to this mailbox again."),
    );
  }
  return {
    accessToken: response.access_token,
    refreshToken,
    expiresAt: (yield* Clock.currentTimeMillis) + (response.expires_in ?? 3600) * 1000,
    ...(scope ? { scope } : {}),
  };
});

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
    return { tokens: yield* toStored(response, undefined, scope), granted };
  }).pipe(authorizationFailure("Microsoft sign-in failed: "));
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
  return yield* keepSignIn(yield* toStored(response, refreshToken), check);
});

const keepSignIn = Effect.fnUntraced(function* (
  tokens: StoredTokens,
  check: (id?: string) => void,
  expectedEmail?: string,
): Effect.fn.Return<MicrosoftSignIn, Error> {
  yield* evaluate(check);
  const profile = yield* Effect.scoped(
    Effect.gen(function* () {
      const client = yield* oauthClient;
      const request = HttpClientRequest.get(GRAPH_ME_URL).pipe(
        HttpClientRequest.bearerToken(tokens.accessToken),
      );
      const response = yield* client.execute(request).pipe(Effect.mapError(httpCause));
      if (response.status < 200 || response.status >= 300) {
        return yield* Effect.fail(
          new Error(`Couldn't ask Microsoft who signed in (${response.status}).`),
        );
      }
      return yield* readProfile(response);
    }),
  );
  const signIn = yield* evaluate(() => signInFromMe(profile));
  if (expectedEmail && signIn.email !== expectedEmail.toLowerCase())
    return yield* Effect.fail(new Error(`Choose ${expectedEmail} when signing in.`));
  yield* store.save(signIn, tokens, check);
  return signIn;
});

const store = oauthFile<StoredTokens>("outlook", {
  schema,
  refresh: (stored) =>
    Effect.gen(function* () {
      const response = yield* tokenRequest(
        { grant_type: "refresh_token", refresh_token: stored.refreshToken ?? "" },
        stored.scope ?? undefined,
      );
      return {
        tokens: {
          ...stored,
          ...(yield* toStored(
            response,
            stored.refreshToken ?? undefined,
            stored.scope ?? undefined,
          )),
        },
        idToken: response.id_token,
      };
    }).pipe(Effect.catchTag("SignInExpired", () => Effect.succeed(null))),
});

export const microsoftAuth: MicrosoftAuth = {
  ...store.auth,
  available: () => Effect.sync(() => clientId() !== ""),
  addAccount,
  addDemoAccount,
  cancelSignIn,
};

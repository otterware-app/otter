import { ProviderRefused } from "@otter/contracts/failures";
import * as Clock from "effect/Clock";
import { HttpClientRequest, HttpClientResponse } from "effect/http";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Predicate from "effect/Predicate";
import * as Data from "effect/Data";
import { attempt, evaluate } from "@otter/shared/effects";
import {
  GMAIL_MAIL_SCOPE,
  gmailScopes,
  grantedServices,
  type ResourceKind,
} from "@otter/contracts";
import type { DemoGmailMailbox } from "@otter/contracts/demo";
import {
  captureAuthorization,
  UserError,
  httpCause,
  GMAIL_ACCESS_MISSING_MESSAGE,
  GOOGLE_UNAVAILABLE_MESSAGE,
  type MailAccount,
  type GoogleAuth,
  type GoogleSignIn,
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
import { getCredentials } from "./credentials-store.ts";
import { authorizationFailure, loopbackSignIn } from "./loopback-sign-in.ts";

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo";

const IDENTITY_SCOPES = ["openid", "email", "profile"];

const userProfile = S.Struct({ email: optionalText, name: optionalText, picture: optionalText });
const readProfile = HttpClientResponse.schemaBodyJson(userProfile);
const isRefused = S.is(ProviderRefused);
const schema = S.StructWithRest(
  S.Struct({ ...storedTokens.schema.fields, clientId: S.optional(S.String) }),
  storedTokens.records,
);
class GoogleUnavailable extends Data.TaggedError("GoogleUnavailable")<{ message: string }> {
  override readonly name = "Error";
}
const UNAVAILABLE_ERRORS = new Set(["internal_failure", "server_error", "temporarily_unavailable"]);
type StoredTokens = typeof schema.Type;

const tokenRequest = Effect.fnUntraced(function* (
  params: Record<string, string>,
  assertActive?: () => void,
) {
  const { clientId, clientSecret } = yield* attempt(getCredentials);
  const request = Effect.gen(function* () {
    if (assertActive) yield* evaluate(assertActive);
    return yield* postTokenForm(
      TOKEN_URL,
      { client_id: clientId, client_secret: clientSecret, ...params },
      ({ status, code, detail }) => {
        if (code === "invalid_grant")
          return new SignInExpired({
            message: `Google sign-in expired (${detail}). Sign in to this account again.`,
          });
        if (status < 500 && !UNAVAILABLE_ERRORS.has(code ?? ""))
          return new UserError(`Google token request failed: ${detail}`);
        return new GoogleUnavailable({ message: `${GOOGLE_UNAVAILABLE_MESSAGE} (${detail})` });
      },
    );
  });
  // An authorization code is spent on the first try; only a refresh can be repeated.
  if (params.grant_type !== "refresh_token") return yield* request;
  return yield* Effect.retry(request, {
    while: Predicate.isTagged("GoogleUnavailable"),
    schedule: Schedule.recurs(2).pipe(
      Schedule.addDelay(({ attempt }) => Effect.succeed(attempt === 1 ? 1000 : 3000)),
    ),
  });
});

const toStored = Effect.fnUntraced(function* (
  clientId: string,
  response: TokenResponse,
  previousRefreshToken?: string,
): Effect.fn.Return<StoredTokens, Error> {
  const refreshToken = response.refresh_token ?? previousRefreshToken;
  if (!refreshToken) {
    return yield* Effect.fail(
      new Error("Google did not return a refresh token. Sign in to this account again."),
    );
  }
  return {
    clientId,
    accessToken: response.access_token,
    refreshToken,
    expiresAt: (yield* Clock.currentTimeMillis) + (response.expires_in ?? 3600) * 1000,
    ...(response.scope ? { scope: response.scope } : {}),
  };
});

const { authorize, cancelSignIn } = loopbackSignIn("Google", AUTHORIZE_URL);

function authorizeInBrowser(opts: {
  purpose: "mail" | "identity";
  services?: ResourceKind[];
  loginHint?: string;
}) {
  return authorize(
    attempt(getCredentials).pipe(
      Effect.map(({ clientId }) => ({
        client_id: clientId,
        scope: (opts.purpose === "mail" ? gmailScopes(opts.services) : IDENTITY_SCOPES).join(" "),
        // Mail always needs a refresh token. Identity only needs the user to choose an account.
        ...(opts.purpose === "mail"
          ? { access_type: "offline", prompt: "consent" }
          : { prompt: "select_account" }),
        ...(opts.loginHint ? { login_hint: opts.loginHint } : {}),
      })),
    ),
  );
}

const addAccount = Effect.fnUntraced(function* (
  loginHint?: string,
  services?: ResourceKind[],
): Effect.fn.Return<GoogleSignIn, Error> {
  const check = captureAuthorization(loginHint);
  const tokens = yield* Effect.gen(function* () {
    const { code, redirectUri, verifier } = yield* authorizeInBrowser({
      purpose: "mail",
      loginHint,
      services,
    });
    yield* evaluate(check);
    const { clientId } = yield* attempt(getCredentials);
    const response = yield* tokenRequest(
      {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      },
      check,
    );
    return yield* toStored(clientId, response);
  }).pipe(authorizationFailure("Google OAuth authorization failed: "));
  // The other scopes are optional: the features that need them fall back without them.
  const wantsMail = !services || services.includes("mail");
  if (wantsMail && tokens.scope && !tokens.scope.split(" ").includes(GMAIL_MAIL_SCOPE)) {
    return yield* Effect.fail(new Error(GMAIL_ACCESS_MISSING_MESSAGE));
  }
  return {
    ...(yield* saveAccount(tokens, check)),
    granted: grantedServices(tokens.scope ?? undefined),
  };
});

const addDemoAccount = Effect.fnUntraced(function* (
  mailbox: DemoGmailMailbox,
): Effect.fn.Return<MailAccount, Error> {
  const check = captureAuthorization(mailbox.email);
  const refreshToken = mailbox.refreshTokens.desktop;
  if (!refreshToken) {
    return yield* Effect.fail(
      new Error(
        `${mailbox.email} has no Mac app sign-in yet: run \`pnpm dev:desktop:demo --login\`.`,
      ),
    );
  }
  const response = yield* tokenRequest(
    { grant_type: "refresh_token", refresh_token: refreshToken },
    check,
  );
  const { clientId } = yield* attempt(getCredentials);
  return yield* saveAccount(yield* toStored(clientId, response, refreshToken), check);
});

const saveAccount = Effect.fnUntraced(function* (
  tokens: StoredTokens,
  check: (id?: string) => void,
): Effect.fn.Return<MailAccount, Error> {
  const userInfo = yield* Effect.gen(function* () {
    yield* evaluate(check);
    const client = yield* oauthClient;
    const request = HttpClientRequest.get(USERINFO_URL).pipe(
      HttpClientRequest.bearerToken(tokens.accessToken),
    );
    const response = yield* client.execute(request).pipe(Effect.mapError(httpCause));
    const { status } = response;
    if (status < 200 || status >= 300) {
      const statusText =
        Option.getOrUndefined(HttpClientResponse.toWeb(response))?.statusText ?? "";
      return yield* new ProviderRefused({
        status,
        message: `Failed to fetch Google user info: ${status} ${statusText}`,
      });
    }
    return yield* readProfile(response);
  }).pipe(
    Effect.scoped,
    Effect.retry({
      while: (failure) => isRefused(failure) && (failure.status ?? 0) >= 500,
      schedule: Schedule.recurs(3).pipe(
        Schedule.addDelay(({ attempt }) => Effect.succeed(attempt * 1000)),
      ),
    }),
  );
  if (!userInfo.email) {
    return yield* Effect.fail(new Error("Google user info did not return an email address."));
  }

  const email = userInfo.email;
  return yield* store.save(
    { email, name: userInfo.name ?? email, picture: userInfo.picture },
    tokens,
    check,
  );
});

const signInForIdToken = Effect.fnUntraced(function* (): Effect.fn.Return<string, Error> {
  const { code, redirectUri, verifier } = yield* authorizeInBrowser({ purpose: "identity" });
  const response = yield* tokenRequest({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  });
  if (!response.id_token)
    return yield* Effect.fail(new Error("Google did not return an ID token."));
  return response.id_token;
});

const store = oauthFile<StoredTokens>("gmail", {
  schema,
  accepts: attempt(getCredentials).pipe(
    Effect.map(
      ({ clientId }) =>
        (tokens) =>
          tokens.clientId === clientId,
    ),
  ),
  refresh: (stored, assertActive) =>
    Effect.gen(function* () {
      const response = yield* tokenRequest(
        { grant_type: "refresh_token", refresh_token: stored.refreshToken ?? "" },
        assertActive,
      );
      yield* evaluate(assertActive);
      const { clientId } = yield* attempt(getCredentials);
      return {
        tokens: {
          ...stored,
          ...(yield* toStored(clientId, response, stored.refreshToken ?? undefined)),
        },
        idToken: response.id_token,
      };
    }).pipe(Effect.catchTag("SignInExpired", () => Effect.succeed(null))),
});

export const googleAuth: GoogleAuth = {
  ...store.auth,
  addAccount,
  addDemoAccount,
  cancelSignIn,
  signInForIdToken,
};

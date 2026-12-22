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
  GMAIL_ACCESS_MISSING_MESSAGE,
  GOOGLE_UNAVAILABLE_MESSAGE,
  type MailAccount,
  type GoogleAuth,
  type GoogleSignIn,
} from "@otter/core";

import {
  oauthFile,
  storedTokens,
  tokenResponse,
  readTokenFailure,
  readTokenResponse,
  SignInExpired,
} from "./oauth-file.ts";
import { getCredentials } from "./credentials-store.ts";
import { authorizationFailure, loopbackSignIn } from "./loopback-sign-in.ts";

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo";

const IDENTITY_SCOPES = ["openid", "email", "profile"];

const optionalText = S.optional(S.String).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
const userProfile = S.Struct({ email: optionalText, name: optionalText, picture: optionalText });
const readProfile = S.decodeUnknownEffect(userProfile);
const schema = S.StructWithRest(
  S.Struct({ ...storedTokens.schema.fields, clientId: S.optional(S.String) }),
  storedTokens.records,
);
class GoogleUnavailable extends Data.TaggedError("GoogleUnavailable")<{ message: string }> {
  override readonly name = "Error";
}
const UNAVAILABLE_ERRORS = new Set(["internal_failure", "server_error", "temporarily_unavailable"]);
type StoredTokens = typeof schema.Type;
type TokenResponse = typeof tokenResponse.Type;

const tokenRequest = Effect.fnUntraced(function* (
  params: Record<string, string>,
  assertActive?: () => void,
): Effect.fn.Return<TokenResponse, Error | SignInExpired | GoogleUnavailable> {
  const { clientId, clientSecret } = yield* attempt(getCredentials);
  const request = Effect.gen(function* () {
    if (assertActive) yield* evaluate(assertActive);
    const response = yield* attempt((signal) =>
      fetch(TOKEN_URL, {
        signal,
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }),
      }),
    );
    const body: unknown = yield* attempt(() => response.json()).pipe(
      Effect.orElseSucceed(() => ({})),
    );
    const json = yield* readTokenFailure(body);
    if (response.ok && !json.error) return yield* readTokenResponse(body);
    const detail = json.error_description || json.error || `HTTP ${response.status}`;
    if (json.error === "invalid_grant")
      return yield* Effect.fail(
        new SignInExpired({
          message: `Google sign-in expired (${detail}). Sign in to this account again.`,
        }),
      );
    if (response.status < 500 && !UNAVAILABLE_ERRORS.has(json.error ?? "")) {
      return yield* Effect.fail(new Error(`Google token request failed: ${detail}`));
    }
    return yield* Effect.fail(
      new GoogleUnavailable({ message: `${GOOGLE_UNAVAILABLE_MESSAGE} (${detail})` }),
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

function toStored(
  clientId: string,
  response: TokenResponse,
  previousRefreshToken?: string,
): StoredTokens {
  const refreshToken = response.refresh_token ?? previousRefreshToken;
  if (!refreshToken) {
    throw new Error("Google did not return a refresh token. Sign in to this account again.");
  }
  return {
    clientId,
    accessToken: response.access_token,
    refreshToken,
    expiresAt: Date.now() + (response.expires_in ?? 3600) * 1000,
    ...(response.scope ? { scope: response.scope } : {}),
  };
}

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
    return yield* evaluate(() => toStored(clientId, response));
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
  return yield* saveAccount(
    yield* evaluate(() => toStored(clientId, response, refreshToken)),
    check,
  );
});

const saveAccount = Effect.fnUntraced(function* (
  tokens: StoredTokens,
  check: (id?: string) => void,
): Effect.fn.Return<MailAccount, Error> {
  // Right after a new grant, Google can answer 500 for a few seconds.
  const userInfoResponse = yield* Effect.gen(function* () {
    yield* evaluate(check);
    return yield* attempt((signal) =>
      fetch(USERINFO_URL, {
        signal,
        headers: { Authorization: `Bearer ${tokens.accessToken}` },
      }),
    );
  }).pipe(
    Effect.repeat({
      while: (response) => response.status >= 500,
      schedule: Schedule.recurs(3).pipe(
        Schedule.addDelay(({ attempt }) => Effect.succeed(attempt * 1000)),
      ),
    }),
  );
  if (!userInfoResponse.ok) {
    return yield* Effect.fail(
      new Error(
        `Failed to fetch Google user info: ${userInfoResponse.status} ${userInfoResponse.statusText}`,
      ),
    );
  }
  const body: unknown = yield* attempt(() => userInfoResponse.json());
  const userInfo = yield* readProfile(body);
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
    Effect.runPromise(
      Effect.gen(function* (): Effect.fn.Return<
        { tokens: StoredTokens; idToken?: string },
        Error | SignInExpired
      > {
        const response = yield* tokenRequest(
          { grant_type: "refresh_token", refresh_token: stored.refreshToken ?? "" },
          assertActive,
        );
        yield* evaluate(assertActive);
        const { clientId } = yield* attempt(getCredentials);
        return {
          tokens: {
            ...stored,
            ...(yield* evaluate(() =>
              toStored(clientId, response, stored.refreshToken ?? undefined),
            )),
          },
          idToken: response.id_token,
        };
      }).pipe(Effect.catchTag("SignInExpired", () => Effect.succeed(null))),
    ),
});

export const googleAuth: GoogleAuth = {
  ...store.auth,
  addAccount: (hint, services) => Effect.runPromise(addAccount(hint, services)),
  addDemoAccount: (mailbox) => Effect.runPromise(addDemoAccount(mailbox)),
  cancelSignIn,
  signInForIdToken: () => Effect.runPromise(signInForIdToken()),
};

import * as S from "effect/Schema";
/**
 * Otter account sign-in, with better-auth (served under /v1/auth).
 *
 * The desktop and iPhone apps sign in to Google themselves and hand the relay the ID token
 * (`POST /v1/auth/sign-in/social`, `{ provider: "google", idToken }`); the
 * bearer plugin answers with a session token the app keeps. One session per
 * device, so Settings can list and sign out devices.
 *
 * The browser pages also sign in with Microsoft, and with an email and password once the
 * address is confirmed. One verified address is one account, however it signs in.
 */

import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { oauthProvider } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { bearer, jwt } from "better-auth/plugins";
import { D1Client } from "@effect/sql-d1/D1Client";

import { MICROSOFT_CONSUMER_TENANT } from "@otter/contracts";
import type { SignInMethod } from "@otter/contracts/relay";
import { GOOGLE_JWKS_URL, remoteKeys, verifyGoogleJwt } from "@otter/shared/google-jwt";
import * as schema from "./schema.ts";
import type { Db } from "./store.ts";
import type { Env } from "./env.ts";
import { sendPasswordEmail, sendVerificationEmail } from "./email.ts";

const DAY_S = 24 * 60 * 60;

export const googleKeys = (env: Env) => remoteKeys(env.GOOGLE_JWKS_URL || GOOGLE_JWKS_URL);

/** The audiences of ID tokens from Otter applications' Google sign-ins. */
export const googleClientIds = (env: Env) =>
  [
    env.GOOGLE_AUTH_CLIENT_ID,
    env.GOOGLE_WEB_CLIENT_ID,
    env.GOOGLE_CLIENT_ID,
    env.GOOGLE_CALENDAR_CLIENT_ID,
    env.GOOGLE_OTTERWARE_CLIENT_ID,
    ...(env.GOOGLE_IOS_CLIENT_ID ?? "").split(","),
    ...(env.GOOGLE_LEGACY_CLIENT_IDS ?? "").split(","),
  ].filter((id): id is string => Boolean(id));

/** The sign-in methods this deployment offers besides Google. */
export const signInOptions = (env: Env) => ({
  microsoft: Boolean(env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET),
  password: Boolean(env.RESEND_API_KEY),
});

const methodOf: Record<string, SignInMethod> = {
  google: "google",
  microsoft: "microsoft",
  credential: "password",
};

const providerRow = S.Struct({ providerId: S.String });
/** How a user can sign in, in the order the methods were added. */
export const signInMethods = Effect.fnUntraced(function* (userId: string) {
  const sql = yield* D1Client;
  const read = sql`SELECT provider_id AS providerId FROM account WHERE user_id=${userId} ORDER BY created_at`;
  const rows = yield* read.pipe(
    Effect.catch((error) => {
      for (let cause = error.reason.cause; cause instanceof Error; cause = cause.cause)
        if (/^D1_ERROR: internal error\b/i.test(cause.message)) return read;
      return Effect.fail(error);
    }),
  );
  const accounts = yield* S.decodeUnknownEffect(S.Array(providerRow))(rows);
  return [...new Set(accounts.flatMap((account) => methodOf[account.providerId] ?? []))];
});

/**
 * The address a Microsoft ID token names, and whether it proves it. A work or school tenant
 * can put any unverified address in `email` ("nOAuth"), so trust it only for personal
 * accounts, when Microsoft says the domain is verified (`xms_edov`), or when it is the
 * user's UPN, which must be in one of the tenant's verified domains.
 */
export function microsoftEmail(claims: Record<string, unknown>) {
  const upn =
    typeof claims.preferred_username === "string" && claims.preferred_username.includes("@")
      ? claims.preferred_username.toLowerCase()
      : undefined;
  const email = typeof claims.email === "string" ? claims.email.toLowerCase() : upn;
  const emailVerified =
    Boolean(email) &&
    (claims.tid === MICROSOFT_CONSUMER_TENANT || claims.xms_edov === true || email === upn);
  return { email, emailVerified };
}

export function createAuth(env: Env, db: Db, legacy = false) {
  const options = signInOptions(env);
  /**
   * A verified sign-in proves the address. A password sign-up that never confirmed it gives
   * way: anyone could have chosen its password, and it never had a session.
   */
  const releaseUnconfirmed = Effect.fnUntraced(function* (email: unknown) {
    if (typeof email !== "string") return;
    const sql = yield* D1Client;
    yield* sql`DELETE FROM user WHERE email=${email.toLowerCase()} AND email_verified=${0}
 AND NOT EXISTS (SELECT 1 FROM account WHERE account.user_id=user.id AND account.provider_id != ${"credential"})`;
  });
  const auth = betterAuth({
    appName: "Otter",
    baseURL: legacy ? env.MAIL_AUTH_URL : env.BETTER_AUTH_URL,
    basePath: "/v1/auth",
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(db.adapter, { provider: "sqlite", schema }),
    // The web app signs in with Google by redirect, and comes back to its origin.
    trustedOrigins: [env.APP_ORIGIN, env.BETTER_AUTH_URL, env.MAIL_AUTH_URL],
    socialProviders: {
      google: {
        // The web client does the redirect sign-in; ID tokens may come from either app.
        clientId: googleClientIds(env),
        clientSecret: env.GOOGLE_AUTH_CLIENT_SECRET ?? env.GOOGLE_WEB_CLIENT_SECRET ?? "",
        redirectURI: `${env.MAIL_AUTH_URL}/v1/auth/callback/google`,
        verifyIdToken: (token) =>
          Effect.runPromise(
            Effect.isSuccess(verifyGoogleJwt(token, googleClientIds(env), googleKeys(env))),
          ),
        mapProfileToUser: (profile) =>
          db.run(
            Effect.gen(function* () {
              if (profile.email_verified) yield* releaseUnconfirmed(profile.email);
              return {};
            }),
          ),
      },
      ...(options.microsoft && {
        microsoft: {
          clientId: env.MICROSOFT_CLIENT_ID!,
          clientSecret: env.MICROSOFT_CLIENT_SECRET!,
          // Work, school and personal accounts.
          tenantId: "common",
          redirectURI: `${env.BETTER_AUTH_URL}/v1/auth/callback/microsoft`,
          // Sign-in only: no Graph access, refresh token or profile photo.
          disableDefaultScope: true,
          scope: ["openid", "email", "profile"],
          disableProfilePhoto: true,
          prompt: "select_account",
          mapProfileToUser: (profile) =>
            db.run(
              Effect.gen(function* () {
                const address = microsoftEmail(profile);
                if (address.emailVerified) yield* releaseUnconfirmed(address.email);
                return address;
              }),
            ),
        },
      }),
    },
    // Better Auth links a provider to the account with its address only when both sides
    // verified it. Passwords join an account through a link emailed to its address.
    emailAndPassword: {
      enabled: options.password,
      requireEmailVerification: true,
      minPasswordLength: 10,
      sendResetPassword: ({ user, url }) =>
        Effect.runPromise(sendPasswordEmail(env, user.email, url)),
      // The link went to the address, so choosing a password with it confirms the address.
      onPasswordReset: ({ user }) =>
        db.run(
          Effect.gen(function* () {
            if (!user.emailVerified) {
              const sql = yield* D1Client;
              yield* sql`UPDATE user SET email_verified=${1}, updated_at=${Date.now()} WHERE id=${user.id}`;
            }
          }),
        ),
      // Signing up with a known address emails it a link to choose a password instead.
      // The response looks the same either way, so it doesn't reveal who has an account.
      onExistingUserSignUp: ({ user }): Promise<void> =>
        Effect.runPromise(
          Effect.gen(function* () {
            yield* attempt(() =>
              auth.api.requestPasswordReset({
                body: {
                  email: user.email,
                  redirectTo: `${env.BETTER_AUTH_URL}/otter/reset-password`,
                },
              }),
            );
          }),
        ),
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: ({ user, url }) =>
        Effect.runPromise(sendVerificationEmail(env, user.email, url)),
    },
    // Workers keep nothing between requests, so the password endpoints count attempts in D1,
    // per client IP. Mail and Code reach the others from shared servers: leave them be.
    rateLimit: {
      enabled: true,
      storage: "database",
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/sign-up/email": { window: 60, max: 3 },
        "/request-password-reset": { window: 60, max: 3 },
        "/send-verification-email": { window: 60, max: 3 },
        "/reset-password": { window: 60, max: 5 },
        "/**": false,
      },
    },
    session: {
      // A desktop app stays signed in: sessions last 90 days and renew with use.
      expiresIn: 90 * DAY_S,
      updateAge: DAY_S,
      // Deleting the account needs no recent sign-in; the app asks for confirmation.
      freshAge: 0,
    },
    // Old Mail clients only confirm deleting Mail data. Shared accounts must
    // confirm the wider effect on the account page before this endpoint runs.
    user: {
      // Never create an account or link one on an address Microsoft didn't verify.
      validateUserInfo: ({ user, source }) => {
        if (
          source.oauth?.providerId === "microsoft" &&
          source.action !== "sign-in" &&
          !user.emailVerified
        )
          return {
            error: "microsoft_email_unverified",
            errorDescription: "Microsoft hasn't verified this account's email address.",
          };
      },
      deleteUser: {
        enabled: true,
        beforeDelete: (user) =>
          db.run(
            Effect.gen(function* () {
              const sql = yield* D1Client;
              const [linked] =
                yield* sql`SELECT 1 FROM identity_apps WHERE user_id=${user.id} LIMIT 1`;
              if (linked)
                return yield* Effect.fail(
                  new APIError("FORBIDDEN", {
                    message: `This account also signs in to other Otter apps. Manage deletion at ${env.BETTER_AUTH_URL}/otter/account.`,
                  }),
                );
            }),
          ),
      },
    },
    disabledPaths: ["/token"],
    plugins: [
      bearer(),
      jwt({
        jwt: { issuer: `${env.BETTER_AUTH_URL}/v1/auth` },
        jwks: { keyPairConfig: { alg: "RS256" } },
        disableSettingJwtHeader: true,
      }),
      oauthProvider({
        loginPage: `${env.BETTER_AUTH_URL}/otter/sign-in`,
        consentPage: `${env.BETTER_AUTH_URL}/otter/consent`,
        scopes: ["openid", "profile", "email"],
        grantTypes: ["authorization_code"],
        allowDynamicClientRegistration: false,
        clientPrivileges: () => false,
        customIdTokenClaims: ({ user, metadata, scopes }) =>
          db.run(
            Effect.gen(function* () {
              const appId = metadata?.app;
              if (appId === "otter-drive") {
                const sql = yield* D1Client;
                yield* sql`INSERT INTO identity_apps (user_id,app_id,linked_at) VALUES (${user.id},${"otter-drive"},${Date.now()}) ON CONFLICT DO NOTHING`;
              }
              return {
                ...(scopes.includes("email")
                  ? { email: user.email, email_verified: user.emailVerified }
                  : {}),
                ...(scopes.includes("profile") ? { name: user.name, picture: user.image } : {}),
              };
            }),
          ),
      }),
    ],
    databaseHooks: {
      session: {
        delete: {
          // Signed out or revoked: close that device's event stream.
          after: (session) =>
            Effect.runPromise(attempt(() => env.MAIL.disconnect(session.userId, session.id))),
        },
      },
      user: {
        delete: {
          before: (user) => Effect.runPromise(attempt(() => env.MAIL.deleteUser(user.id))),
        },
      },
    },
    advanced: {
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      ...(legacy
        ? env.COOKIE_DOMAIN
          ? { crossSubDomainCookies: { enabled: true, domain: env.COOKIE_DOMAIN } }
          : {}
        : {
            // __Host also prevents an uploaded sibling-origin page from injecting
            // a parent-domain cookie with the same name. Preserve legacy Mail names.
            useSecureCookies: false,
            cookiePrefix: env.BETTER_AUTH_URL.startsWith("https:")
              ? "__Host-otter-accounts"
              : "otter-accounts",
            defaultCookieAttributes: {
              secure: env.BETTER_AUTH_URL.startsWith("https:"),
              path: "/",
            },
          }),
    },
    telemetry: { enabled: false },
  });
  return auth;
}

export type Auth = ReturnType<typeof createAuth>;

import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { oauthProvider } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { bearer, jwt } from "better-auth/plugins";
import { D1Client } from "@effect/sql-d1/D1Client";
import { databaseCause } from "./database.ts";

import { GOOGLE_JWKS_URL, remoteKeys, verifyGoogleJwt } from "@otter/shared/google-jwt";
import * as schema from "./schema.ts";
import { drizzle } from "drizzle-orm/d1";
import type { Env } from "./env.ts";
import * as push from "./push.ts";

const DAY_S = 24 * 60 * 60;

export const googleKeys = (env: Env) => remoteKeys(env.GOOGLE_JWKS_URL || GOOGLE_JWKS_URL);

export const googleClientIds = (env: Env) =>
  [
    env.GOOGLE_GMAIL_CLIENT_ID,
    env.GOOGLE_CLIENT_ID,
    ...(env.GOOGLE_IOS_CLIENT_ID ?? "").split(","),
  ].filter((id): id is string => Boolean(id));

const hub = (env: Env, userId: string) => env.USER_HUB.get(env.USER_HUB.idFromName(userId));

export function createAuth(env: Env, client: typeof D1Client.Service) {
  const db = drizzle(env.DB, { schema, casing: "snake_case" });
  const run = <A, E>(work: Effect.Effect<A, E, D1Client>) =>
    Effect.runPromise(
      work.pipe(Effect.provideService(D1Client, client), Effect.mapError(databaseCause)),
    );
  return betterAuth({
    appName: "Otter",
    baseURL: env.BETTER_AUTH_URL,
    basePath: "/v1/auth",
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(db, { provider: "sqlite", schema }),
    trustedOrigins: [env.APP_ORIGIN],
    socialProviders: {
      google: {
        clientId: googleClientIds(env),
        clientSecret: env.GOOGLE_GMAIL_CLIENT_SECRET,
        verifyIdToken: (token) =>
          Effect.runPromise(
            Effect.isSuccess(verifyGoogleJwt(token, googleClientIds(env), googleKeys(env))),
          ),
      },
    },
    session: {
      expiresIn: 90 * DAY_S,
      updateAge: DAY_S,
      // Deleting the account needs no recent sign-in; the app asks for confirmation.
      freshAge: 0,
    },
    // Old Mail clients only confirm deleting Mail data. Shared accounts must
    // confirm the wider effect on the account page before this endpoint runs.
    user: {
      deleteUser: {
        enabled: true,
        beforeDelete: (user) =>
          run(
            Effect.gen(function* () {
              const sql = yield* D1Client;
              const [linked] =
                yield* sql`SELECT 1 FROM identity_apps WHERE user_id=${user.id} LIMIT 1`;
              if (linked)
                return yield* Effect.fail(
                  new APIError("FORBIDDEN", {
                    message: `This account also signs in to Otter Drive. Manage deletion at ${env.BETTER_AUTH_URL}/otter/account.`,
                  }),
                );
            }),
          ),
      },
    },
    disabledPaths: ["/token"],
    plugins: [
      bearer(),
      jwt({ jwks: { keyPairConfig: { alg: "RS256" } }, disableSettingJwtHeader: true }),
      oauthProvider({
        loginPage: `${env.BETTER_AUTH_URL}/otter/sign-in`,
        consentPage: `${env.BETTER_AUTH_URL}/otter/consent`,
        scopes: ["openid", "profile", "email"],
        grantTypes: ["authorization_code"],
        allowDynamicClientRegistration: false,
        clientPrivileges: () => false,
        customIdTokenClaims: ({ user, metadata, scopes }) =>
          run(
            Effect.gen(function* () {
              if (metadata?.app === "otter-drive") {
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
          after: (session) =>
            run(
              Effect.gen(function* () {
                yield* push.remove(session.userId, session.id, true);
                yield* attempt(() => hub(env, session.userId).disconnect(session.id));
              }),
            ),
        },
      },
      user: {
        delete: {
          after: (user) =>
            Effect.runPromise(
              Effect.gen(function* () {
                yield* attempt(() => hub(env, user.id).disconnect());
              }),
            ),
        },
      },
    },
    advanced: env.COOKIE_DOMAIN
      ? { crossSubDomainCookies: { enabled: true, domain: env.COOKIE_DOMAIN } }
      : {},
    telemetry: { enabled: false },
  });
}

export type Auth = ReturnType<typeof createAuth>;

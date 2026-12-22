import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { accountsSession } from "@otter/shared/accounts-session";
import { apiKey } from "@better-auth/api-key";
import { betterAuth } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import {
  admin as adminPlugin,
  bearer,
  deviceAuthorization,
  genericOAuth,
  jwt,
} from "better-auth/plugins";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import type { DriveSessionResponse } from "@otter/contracts/relay";
import { authorizeNewUser, normalizeEmail } from "./auth-policy";
import { isPreviewHost } from "./host-policy";
import type { Env } from "./types";

const readDeviceSession = S.decodeUnknownSync(
  S.StructWithRest(S.Struct({ id: S.String, token: S.String, userId: S.String }), [
    S.Record(recordKey, S.Unknown),
  ]),
);

function readSession(env: Env, authorization: string) {
  return accountsSession(env.OTTER_AUTH_URL, authorization).pipe(
    Effect.mapError(() => new APIError("SERVICE_UNAVAILABLE")),
  );
}

export function createAuth(env: Env) {
  // Bind each callback to its verified token, even when a user signs in on
  // two browsers concurrently and the stored provider token gets replaced.
  const otterSessions = new WeakMap<object, { sid: string; sub: string }>();
  return betterAuth({
    appName: "Otter Drive",
    baseURL: env.APP_URL,
    basePath: "/api/auth",
    // The jwt plugin signs only what Drive tells Otter's relay (changes.ts): no token for a session.
    disabledPaths: ["/token"],
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: (request) => {
      // PR preview deployments serve the app on the worker's own
      // *.workers.dev version URL; trust that same-origin host only.
      if (!request) return [env.APP_URL];
      const { hostname, origin } = new URL(request.url);
      return isPreviewHost(hostname) ? [env.APP_URL, origin] : [env.APP_URL];
    },
    session: {
      expiresIn: 60 * 60 * 24 * 90,
      additionalFields: {
        otterSessionId: { type: "string", required: false, input: false },
      },
    },
    emailAndPassword: { enabled: false },
    // Existing users are linked by the migration, never by an email match.
    account: { accountLinking: { enabled: false } },
    user: {
      validateUserInfo: ({ user, source }, context) =>
        Effect.runPromise(
          Effect.gen(function* () {
            if (!user.emailVerified)
              return {
                error: "email_not_verified",
                errorDescription: "Verify your Google email before signing in.",
              };
            const subject = source.oauth?.profile?.sub;
            const sid = source.oauth?.profile?.sid;
            if (
              source.oauth?.providerId !== "otter" ||
              typeof subject !== "string" ||
              typeof sid !== "string"
            )
              return {
                error: "invalid_identity",
                errorDescription: "Sign in with your Otter account.",
              };
            const deleted = yield* attempt(() =>
              env.DB.prepare("SELECT subject FROM otter_identity_deleted WHERE subject = ?")
                .bind(subject)
                .first(),
            );
            if (deleted)
              return {
                error: "account_deleted",
                errorDescription: "This Otter account has been deleted.",
              };
            otterSessions.set(context.context, { sid, sub: subject });
          }),
        ),
    },
    databaseHooks: {
      session: {
        create: {
          after: (session) =>
            Effect.runPromise(
              Effect.gen(function* () {
                // Memberships and shares name an email until its owner signs in.
                yield* attempt(() =>
                  env.DB.batch(
                    ["drive_member", "share"].map((table) =>
                      env.DB.prepare(
                        `UPDATE ${table} SET user_id = ? WHERE user_id IS NULL AND email = (SELECT lower(email) FROM user WHERE id = ? AND emailVerified = 1)`,
                      ).bind(session.userId, session.userId),
                    ),
                  ),
                );
              }),
            ),
          before: (session, context) =>
            Effect.runPromise(
              Effect.sync(() => {
                return {
                  data: {
                    ...session,
                    ...(context && otterSessions.has(context.context)
                      ? { otterSessionId: otterSessions.get(context.context)?.sid }
                      : {}),
                  },
                };
              }),
            ),
        },
      },
      user: {
        create: {
          before: (user, context) =>
            Effect.runPromise(
              Effect.gen(function* () {
                const identity = context ? otterSessions.get(context.context) : undefined;
                if (!identity)
                  return yield* Effect.fail(
                    new APIError("FORBIDDEN", {
                      message: "Create your account with Otter sign-in.",
                    }),
                  );
                return {
                  data: {
                    ...user,
                    id: identity.sub,
                    email: normalizeEmail(user.email),
                    role: authorizeNewUser(env, user.email),
                  },
                };
              }),
            ),
        },
      },
    },
    advanced: {
      cookiePrefix: "otterdrive",
      database: { generateId: () => crypto.randomUUID() },
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: "lax",
        secure: env.APP_URL.startsWith("https://"),
      },
    },
    plugins: [
      {
        id: "otter-suite-session",
        hooks: {
          after: [
            {
              matcher: (ctx: { path?: string }) => ctx.path === "/get-session",
              handler: createAuthMiddleware((ctx) =>
                Effect.runPromise(
                  Effect.gen(function* () {
                    const returned: unknown = ctx.context.returned;
                    if (!returned || typeof returned !== "object" || !("session" in returned))
                      return;
                    if (!returned.session) return;
                    const device = yield* evaluate(() => readDeviceSession(returned.session));
                    const linked = yield* attempt(() =>
                      env.DB.prepare(
                        "SELECT accounts_token, expires_at FROM otter_suite_session WHERE session_id = ?",
                      )
                        .bind(device.id)
                        .first<{ accounts_token: string; expires_at: number }>(),
                    );
                    if (!linked) return;
                    if (linked.expires_at <= Date.now()) {
                      yield* attempt(() => ctx.context.internalAdapter.deleteSession(device.token));
                      return ctx.json(null);
                    }
                    // This private table never appears in the browser's session JSON.
                    const parent = yield* readSession(env, `Bearer ${linked.accounts_token}`);
                    if (parent?.user.id === device.userId) {
                      // Prevent the default sliding session lifetime from extending this grant.
                      yield* attempt(() =>
                        env.DB.prepare("UPDATE session SET expiresAt = ? WHERE id = ?")
                          .bind(new Date(linked.expires_at).toISOString(), device.id)
                          .run(),
                      );
                      return ctx.json({
                        ...returned,
                        session: {
                          ...device,
                          expiresAt: new Date(linked.expires_at),
                        },
                      });
                    }
                    yield* attempt(() => ctx.context.internalAdapter.deleteSession(device.token));
                    return ctx.json(null);
                  }),
                ),
              ),
            },
          ],
        },
        endpoints: {
          suiteSession: createAuthEndpoint("/suite-session", { method: "POST" }, (ctx) =>
            Effect.runPromise(
              Effect.gen(function* () {
                const authorization = ctx.headers?.get("authorization");
                if (!authorization?.startsWith("Bearer "))
                  return yield* Effect.fail(new APIError("UNAUTHORIZED"));
                const identity = yield* readSession(env, authorization);
                if (!identity?.session.id) return yield* Effect.fail(new APIError("UNAUTHORIZED"));
                const { expiresAt } = identity.session;
                const subject = identity.user.id;
                const deleted = yield* attempt(() =>
                  env.DB.prepare("SELECT subject FROM otter_identity_deleted WHERE subject = ?")
                    .bind(subject)
                    .first(),
                );
                if (deleted) return yield* Effect.fail(new APIError("UNAUTHORIZED"));
                otterSessions.set(ctx.context, {
                  sid: identity.session.id,
                  sub: subject,
                });
                let user = yield* attempt(() => ctx.context.internalAdapter.findUserById(subject));
                if (!user) {
                  // Never link identities by email. Existing accounts keep their canonical ID.
                  user = yield* attempt(() =>
                    ctx.context.internalAdapter.createUser(
                      {
                        id: subject,
                        email: normalizeEmail(identity.user.email),
                        emailVerified: true,
                        name: identity.user.name || identity.user.email,
                        image: identity.user.image ?? null,
                      },
                      {
                        method: "oauth",
                        oauth: {
                          providerId: "otter",
                          profile: { sub: subject, sid: identity.session.id },
                        },
                      },
                    ),
                  );
                  yield* attempt(() =>
                    ctx.context.internalAdapter.createAccount({
                      userId: subject,
                      accountId: subject,
                      providerId: "otter",
                    }),
                  );
                }
                if (!user || ("banned" in user && user.banned))
                  return yield* Effect.fail(new APIError("FORBIDDEN"));
                const device = yield* attempt(() =>
                  ctx.context.internalAdapter.createSession(
                    subject,
                    false,
                    { expiresAt, otterSessionId: identity.session.id },
                    true,
                  ),
                );
                if (!device) return yield* Effect.fail(new APIError("INTERNAL_SERVER_ERROR"));
                yield* attempt(() =>
                  env.DB.prepare(
                    "INSERT INTO otter_suite_session (session_id, accounts_token, expires_at) VALUES (?, ?, ?)",
                  )
                    .bind(device.id, authorization.slice(7), device.expiresAt.getTime())
                    .run(),
                );
                yield* attempt(() =>
                  env.DB.prepare(
                    "DELETE FROM session WHERE id IN (SELECT session_id FROM otter_suite_session WHERE expires_at < ?)",
                  )
                    .bind(Date.now())
                    .run(),
                );
                yield* attempt(() => setSessionCookie(ctx, { session: device, user }));
                return ctx.json({
                  token: device.token,
                  user: { id: user.id, email: user.email, name: user.name },
                  expiresAt: device.expiresAt.getTime(),
                } satisfies DriveSessionResponse & {
                  user: { id: string; email: string; name: string };
                });
              }),
            ),
          ),
        },
      },
      genericOAuth({
        config: [
          {
            providerId: "otter",
            name: "Otter",
            clientId: "otter-drive",
            discoveryUrl: `${env.OTTER_AUTH_URL}/.well-known/openid-configuration`,
            requireIdTokenVerification: true,
            tokenEndpointAuth: { method: "none" },
            scopes: ["openid", "profile", "email"],
            pkce: true,
            // The browser logout coordinator visits all three cookie owners.
            // Bearer/CLI sign-out continues to end only its own local session.
            disableProviderLogout: true,
          },
        ],
      }),
      adminPlugin({ defaultRole: "user", adminRoles: ["admin"] }),
      deviceAuthorization({
        verificationUri: "/device",
        validateClient: (clientId) => ["otterdrive-cli", "otterware-cli"].includes(clientId),
      }),
      bearer(),
      jwt({
        jwks: { keyPairConfig: { alg: "RS256" } },
        disableSettingJwtHeader: true,
      }),
      apiKey({
        configId: "user",
        references: "user",
        defaultPrefix: "otw_",
        requireName: true,
        apiKeyHeaders: ["x-api-key"],
        rateLimit: {
          enabled: true,
          timeWindow: 60_000,
          maxRequests: 600,
        },
        permissions: {
          defaultPermissions: {
            artifact: ["create", "read", "update"],
          },
        },
      }),
      tanstackStartCookies(),
    ],
  });
}

export type OtterDriveAuth = ReturnType<typeof createAuth>;

import { transportFailure } from "./delivery.ts";
import * as G from "effect/SchemaGetter";
import { notificationError } from "./input-errors.ts";
import { emailAddress, recordKey } from "@otter/contracts/formats";
import * as Data from "effect/Data";
import { input, respond, Refused } from "./route-input.ts";
import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
/** Explicit opt-in provider connections for verified alerts. Credentials are never returned to clients. */
import { Hono } from "hono";

import { base64url, EncryptJWT, jwtDecrypt, jwtVerify, SignJWT } from "jose";
import * as S from "effect/Schema";
import type { ImapSettings, MailProviderKind } from "@otter/contracts/mail";
import type { NotificationConnection } from "@otter/contracts/relay";
import type { App, Env } from "./env.ts";
import { derivedKey } from "./keys.ts";
import { allowed } from "./tunnel.ts";

export type Credential = typeof credentialSchema.Type;
export type Connection = {
  user_id: string;
  email: string;
  provider: MailProviderKind;
  generation: string;
  credential: string;
  status: NotificationConnection["status"];
  updated_at: number;
};
type Authorization = {
  id: string;
  user_id: string;
  email: string;
  provider: "gmail" | "outlook";
  session_id: string;
  session_created_at: number;
  verifier: string;
  return_to: string;
  expires_at: number;
};
export class NotificationFailure extends Data.TaggedError("NotificationFailure")<{
  message: string;
}> {
  constructor(
    readonly reauthorize: boolean,
    readonly reason:
      | "scope_missing"
      | "scope_rejected"
      | "grant_revoked"
      | "provider_authorization"
      | "provider_temporary"
      | "connection_changed" = reauthorize ? "provider_authorization" : "provider_temporary",
    /** The failed call, its status and the provider's error code (`token 400 invalid_grant`). Never a body. */
    readonly detail?: string,
  ) {
    super({
      message: reauthorize
        ? "Notification connection needs authorization."
        : "Notification service is temporarily unavailable.",
    });
  }
}
const email = emailAddress.pipe(
  S.decodeTo(S.String, { decode: G.transform((v) => v.toLowerCase()), encode: G.passthrough() }),
);
const googleScope = "https://www.googleapis.com/auth/gmail.metadata";
const server = S.Struct({
  host: S.String.check(S.isMinLength(1), S.isMaxLength(253)),
  port: S.Int.check(S.isGreaterThanOrEqualTo(1), S.isLessThanOrEqualTo(65535)),
  security: S.Literals(["tls", "starttls"]),
});
const requestSettings = S.Struct({
  username: S.String.check(S.isMinLength(1), S.isMaxLength(320)),
  imap: server,
  smtp: server,
});
const extras = [S.Record(recordKey, S.Unknown)] as const;
const storedServer = S.StructWithRest(server, extras);
const imapSettings = S.StructWithRest(
  S.Struct({ ...requestSettings.fields, imap: storedServer, smtp: storedServer }),
  extras,
);
export const readImapSettings = S.decodeUnknownEffect(imapSettings);
const credentialSchema = S.Union([
  S.StructWithRest(
    S.Struct({
      provider: S.Literals(["gmail", "outlook"]),
      clientId: S.String,
      refreshToken: S.String,
    }),
    extras,
  ),
  S.StructWithRest(
    S.Struct({ provider: S.Literal("imap"), settings: imapSettings, password: S.String }),
    extras,
  ),
]);
const readCredential = S.decodeUnknownResult(credentialSchema);
const readTokens = S.decodeUnknownEffect(
  S.Struct({
    access_token: S.optional(S.NullOr(S.String)),
    refresh_token: S.optional(S.NullOr(S.String)),
    scope: S.optional(S.NullOr(S.String)),
    error: S.optional(S.NullOr(S.String)),
  }),
);
const readProfile = S.decodeUnknownEffect(
  S.Struct({
    emailAddress: S.optional(S.NullOr(S.String)),
    mail: S.optional(S.NullOr(S.String)),
    userPrincipalName: S.optional(S.NullOr(S.String)),
  }),
);
const microsoftScope = "https://graph.microsoft.com/Mail.ReadBasic";
const microsoftIdentityScope = "https://graph.microsoft.com/User.Read";
const authority = "https://login.microsoftonline.com/common/oauth2/v2.0";
const googleClient = (env: Env) => env.NOTIFICATION_GOOGLE_CLIENT_ID || env.GOOGLE_GMAIL_CLIENT_ID;
const googleSecret = (env: Env) =>
  env.NOTIFICATION_GOOGLE_CLIENT_SECRET || env.GOOGLE_GMAIL_CLIENT_SECRET;
const callback = (env: Env, provider: "gmail" | "outlook") =>
  `${env.BETTER_AUTH_URL}${provider === "gmail" ? "/v1/gmail/callback" : "/v1/notifications/callback"}`;
const key = (env: Env) => {
  const secret =
    env.NOTIFICATION_CREDENTIAL_SECRET ||
    (env.DEV_DEMO === "true" ? env.BETTER_AUTH_SECRET : undefined);
  if (!secret)
    return Effect.fail(
      new Refused({ status: 503, message: "Background notifications are not configured." }),
    );
  return derivedKey(secret, "otter-mail notification credentials v1");
};
const stateKey = (env: Env) =>
  derivedKey(env.BETTER_AUTH_SECRET, "otter-mail notification authorization v1");

export function configured(env: Env, provider: MailProviderKind): boolean {
  if (!env.NOTIFICATION_CREDENTIAL_SECRET && env.DEV_DEMO !== "true") return false;
  if (provider === "imap") return true;
  if (provider === "gmail") return Boolean(googleClient(env) && googleSecret(env));
  return Boolean(
    env.NOTIFICATION_MICROSOFT_CLIENT_ID &&
    env.NOTIFICATION_MICROSOFT_CLIENT_SECRET &&
    env.NOTIFICATION_MICROSOFT_CLIENT_ID !== env.MICROSOFT_CLIENT_ID,
  );
}

export const isAuthorizationState = Effect.fnUntraced(function* (
  env: Env,
  state: string,
): Effect.fn.Return<boolean, Error> {
  return yield* Effect.isSuccess(
    Effect.gen(function* () {
      const secretKey = yield* stateKey(env);
      yield* attempt(() =>
        jwtVerify(state, secretKey, {
          audience: "notification-authorization",
          algorithms: ["HS256"],
        }),
      );
    }),
  );
});

export const connection = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  address: string,
): Effect.fn.Return<Connection | null, Error> {
  return yield* attempt(() =>
    env.DB.prepare(
      "SELECT n.* FROM notification_connections n JOIN linked_accounts a ON a.user_id=n.user_id AND a.email=n.email AND a.provider=n.provider WHERE n.user_id=? AND n.email=?",
    )
      .bind(userId, address)
      .first<Connection>(),
  );
});
export const credential = Effect.fnUntraced(function* (
  env: Env,
  row: Connection,
): Effect.fn.Return<Credential, Refused | Error | NotificationFailure> {
  const secretKey = yield* key(env);
  const decoded = yield* attempt(() =>
    jwtDecrypt(row.credential, secretKey, {
      subject: row.user_id,
      audience: "notification-credentials",
    }),
  );
  if (decoded.payload.email !== row.email || decoded.payload.provider !== row.provider)
    return yield* Effect.fail(new NotificationFailure(true));
  const saved = readCredential(decoded.payload);
  if (saved._tag === "Failure") return yield* new NotificationFailure(true);
  return saved.success;
});
export const seal = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  address: string,
  value: Credential,
): Effect.fn.Return<string, Error | Refused> {
  const secretKey = yield* key(env);
  return yield* attempt(() =>
    new EncryptJWT({ ...value, email: address })
      .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
      .setSubject(userId)
      .setAudience("notification-credentials")
      .setIssuedAt()
      .encrypt(secretKey),
  );
});
export const save = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  address: string,
  value: Credential,
  session?: { id: string; createdAt: number; expiresAt?: number },
): Effect.fn.Return<void, Refused | Error | NotificationFailure> {
  const generation = crypto.randomUUID();
  const encrypted = yield* seal(env, userId, address, value);
  const result = yield* attempt(() =>
    env.DB.prepare(`INSERT INTO notification_connections (user_id,email,provider,generation,credential,status,updated_at)
    SELECT user_id,email,provider,?,?,'connecting',? FROM linked_accounts WHERE user_id=? AND email=? AND provider=?
    AND NOT EXISTS (SELECT 1 FROM push_revocations WHERE user_id=? AND (session_id=? OR (session_id='' AND revoked_at>=?))) AND ? > ?
    ON CONFLICT(user_id,email) DO UPDATE SET generation=excluded.generation,credential=excluded.credential,status='connecting',updated_at=excluded.updated_at`)
      .bind(
        generation,
        encrypted,
        Date.now(),
        userId,
        address,
        value.provider,
        userId,
        session?.id ?? "",
        session?.createdAt ?? Date.now(),
        session?.expiresAt ?? Number.MAX_SAFE_INTEGER,
        Date.now(),
      )
      .run(),
  );
  if (!result.meta.changes)
    return yield* new Refused({ status: 401, message: "Mailbox access ended. Sign in again." });
  if (!(yield* connection(env, userId, address)))
    return yield* new Refused({ status: 404, message: "Mailbox was removed." });
  yield* attempt(() => watcher(env, userId, address).start(userId, address));
  const current = yield* connection(env, userId, address);
  if (!current || current.generation !== generation)
    return yield* Effect.fail(new NotificationFailure(true, "connection_changed"));
  if (current.status === "reauthorize") return yield* Effect.fail(new NotificationFailure(true));
});
export function watcher(env: Env, userId: string, address: string) {
  return env.NOTIFICATION_MAILBOX.get(
    env.NOTIFICATION_MAILBOX.idFromName(JSON.stringify([userId, address])),
  );
}
/**
 * Brings a watcher's next check forward. A watcher Cloudflare resets mid-call (its storage stalled
 * past the runtime's 30-second limit, or new code rolled out) keeps its own alarm, so that check
 * still runs; nothing is lost but the head start.
 */
export const nudge = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  address: string,
): Effect.fn.Return<void, Error> {
  yield* attempt(() => watcher(env, userId, address).changed()).pipe(
    Effect.catch((error) => {
      if (!("durableObjectReset" in error && error.durableObjectReset)) return Effect.fail(error);
      console.warn("Notification watcher was reset", { message: error.message });
      return Effect.void;
    }),
  );
});
export const remove = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  address: string,
): Effect.fn.Return<void, Error> {
  yield* attempt(() =>
    env.DB.batch([
      env.DB.prepare("DELETE FROM notification_connections WHERE user_id=? AND email=?").bind(
        userId,
        address,
      ),
      env.DB.prepare("DELETE FROM notification_authorizations WHERE user_id=? AND email=?").bind(
        userId,
        address,
      ),
    ]),
  );
  yield* attempt(() => watcher(env, userId, address).stop());
  yield* attempt(() => env.USER_HUB.get(env.USER_HUB.idFromName(userId)).forgetPush(address));
});

export function failureDetail(call: string, status: number, code: unknown): string {
  return typeof code === "string" && /^[A-Za-z_]{1,40}$/.test(code)
    ? `${call} ${status} ${code}`
    : `${call} ${status}`;
}

/** Enforce actual token scopes, including refresh responses; don't trust the requested scope or client name. */
export function validateScopes(provider: "gmail" | "outlook", scope: unknown): void {
  if (typeof scope !== "string") throw new NotificationFailure(true, "scope_missing");
  const granted = new Set(
    scope
      .split(/\s+/)
      .filter(Boolean)
      .map((s) => s.toLowerCase().replace("https://graph.microsoft.com/", "")),
  );
  const required = provider === "gmail" ? googleScope : "mail.readbasic";
  const allowedScopes =
    provider === "gmail"
      ? new Set([
          googleScope,
          "openid",
          "email",
          "profile",
          "https://www.googleapis.com/auth/userinfo.email",
          "https://www.googleapis.com/auth/userinfo.profile",
        ])
      : new Set(["mail.readbasic", "user.read", "openid", "email", "profile", "offline_access"]);
  if (!granted.has(required)) throw new NotificationFailure(true, "scope_missing");
  if ([...granted].some((s) => !allowedScopes.has(s)))
    throw new NotificationFailure(true, "scope_rejected");
}
type Tokens = { access_token: string; refresh_token?: string; scope?: string };
export const tokenRequest = Effect.fnUntraced(function* (
  env: Env,
  provider: "gmail" | "outlook",
  params: Record<string, string>,
): Effect.fn.Return<Tokens, Error | NotificationFailure> {
  const clientId = provider === "gmail" ? googleClient(env) : env.NOTIFICATION_MICROSOFT_CLIENT_ID;
  const secret =
    provider === "gmail" ? googleSecret(env) : env.NOTIFICATION_MICROSOFT_CLIENT_SECRET;
  const url =
    provider === "gmail"
      ? (env.GOOGLE_TOKEN_URL ?? "https://oauth2.googleapis.com/token")
      : (env.MICROSOFT_TOKEN_URL ?? `${authority}/token`);
  const { response, body } = yield* Effect.gen(function* () {
    const response = yield* attempt((signal) =>
      fetch(url, {
        redirect: "manual",
        method: "POST",
        body: new URLSearchParams({
          client_id: clientId!,
          client_secret: secret!,
          ...(provider === "outlook"
            ? { scope: `${microsoftIdentityScope} ${microsoftScope} offline_access` }
            : {}),
          ...params,
        }),
        signal,
      }),
    );
    const value = yield* attempt(() => response.json());
    const body = yield* readTokens(value);
    return { response, body };
  }).pipe(
    Effect.interruptible,
    Effect.mapError(transportFailure),
    Effect.timeout(8000),
    Effect.catchTag("TimeoutError", () =>
      Effect.fail(new NotificationFailure(false, undefined, "token timeout")),
    ),
  );
  if (!response.ok || !body.access_token) {
    const revoked = body.error === "invalid_grant" || body.error === "interaction_required";
    return yield* Effect.fail(
      new NotificationFailure(
        revoked || response.status === 401,
        revoked
          ? "grant_revoked"
          : response.status === 401
            ? "provider_authorization"
            : "provider_temporary",
        failureDetail("token", response.status, body.error),
      ),
    );
  }
  yield* evaluate(() => validateScopes(provider, body.scope));
  return {
    access_token: body.access_token,
    refresh_token: body.refresh_token ?? undefined,
    scope: body.scope ?? undefined,
  };
});
export const accessToken = Effect.fnUntraced(function* (
  env: Env,
  row: Connection,
): Effect.fn.Return<string, Refused | Error | NotificationFailure> {
  const saved = yield* credential(env, row);
  if (saved.provider === "imap") return yield* Effect.fail(new NotificationFailure(true));
  const expected =
    saved.provider === "gmail" ? googleClient(env) : env.NOTIFICATION_MICROSOFT_CLIENT_ID;
  if (!configured(env, saved.provider) || saved.clientId !== expected)
    return yield* Effect.fail(new NotificationFailure(true, "connection_changed"));
  // The provider may invalidate the old token as soon as it answers.
  const token = yield* Effect.uninterruptible(
    Effect.gen(function* () {
      const token = yield* tokenRequest(env, saved.provider, {
        grant_type: "refresh_token",
        refresh_token: saved.refreshToken,
      });
      if (token.refresh_token && token.refresh_token !== saved.refreshToken) {
        const encrypted = yield* seal(env, row.user_id, row.email, {
          ...saved,
          refreshToken: token.refresh_token,
        });
        yield* attempt(() =>
          env.DB.prepare(
            "UPDATE notification_connections SET credential=? WHERE user_id=? AND email=? AND generation=? AND credential=?",
          )
            .bind(encrypted, row.user_id, row.email, row.generation, row.credential)
            .run(),
        );
        // A concurrent refresh may already have saved a newer rotation. Never overwrite it.
      }
      return token;
    }),
  );
  const current = yield* connection(env, row.user_id, row.email);
  if (current?.generation !== row.generation)
    return yield* Effect.fail(new NotificationFailure(true, "connection_changed"));
  return token.access_token;
});

export const complete = Effect.fnUntraced(function* (
  env: Env,
  state: string,
  code?: string,
): Effect.fn.Return<Authorization, Refused | Error | NotificationFailure> {
  const secretKey = yield* stateKey(env);
  const verified = yield* attempt(() =>
    jwtVerify(state, secretKey, {
      audience: "notification-authorization",
      algorithms: ["HS256"],
    }),
  );
  const id = verified.payload.jti;
  if (!id) return yield* new Refused({ status: 400 });
  const request = yield* attempt(() =>
    env.DB.prepare(
      "DELETE FROM notification_authorizations WHERE id=? AND expires_at>? RETURNING *",
    )
      .bind(id, Date.now())
      .first<Authorization>(),
  );
  if (!request || request.user_id !== verified.payload.sub)
    return yield* new Refused({
      status: 400,
      message: "Authorization expired. Start again in the app.",
    });
  if (!code) return request;
  const revoked = yield* attempt(() =>
    env.DB.prepare(
      "SELECT 1 FROM push_revocations WHERE user_id=? AND (session_id=? OR (session_id='' AND revoked_at>=?))",
    )
      .bind(request.user_id, request.session_id, request.session_created_at)
      .first(),
  );
  if (revoked) return yield* new Refused({ status: 401 });
  const tokens = yield* tokenRequest(env, request.provider, {
    grant_type: "authorization_code",
    code,
    code_verifier: request.verifier,
    redirect_uri: callback(env, request.provider),
  });
  const url =
    request.provider === "gmail"
      ? `${env.NOTIFICATION_GOOGLE_API_ORIGIN ?? "https://gmail.googleapis.com"}/gmail/v1/users/me/profile?fields=emailAddress`
      : `${env.MICROSOFT_GRAPH_URL ?? "https://graph.microsoft.com"}/v1.0/me?$select=mail,userPrincipalName`;
  const { body, refreshToken } = yield* Effect.gen(function* () {
    const profile = yield* attempt((signal) =>
      fetch(url, {
        redirect: "manual",
        headers: { authorization: `Bearer ${tokens.access_token}` },
        signal,
      }),
    );
    if (!profile.ok || !tokens.refresh_token) return yield* new NotificationFailure(true);
    const value = yield* attempt(() => profile.json());
    const body = yield* readProfile(value);
    return { body, refreshToken: tokens.refresh_token };
  }).pipe(Effect.timeout(8000));
  const address =
    request.provider === "gmail" ? body.emailAddress : (body.mail ?? body.userPrincipalName);
  if (address?.toLowerCase() !== request.email)
    return yield* new Refused({
      status: 403,
      message: "Authorize the mailbox you selected in the app.",
    });
  // Recheck after the network requests: removal or session revocation must win an in-flight exchange.
  if (
    yield* attempt(() =>
      env.DB.prepare(
        "SELECT 1 FROM push_revocations WHERE user_id=? AND (session_id=? OR (session_id='' AND revoked_at>=?))",
      )
        .bind(request.user_id, request.session_id, request.session_created_at)
        .first(),
    )
  )
    return yield* new Refused({ status: 401 });
  yield* save(
    env,
    request.user_id,
    request.email,
    {
      provider: request.provider,
      clientId: (request.provider === "gmail"
        ? googleClient(env)
        : env.NOTIFICATION_MICROSOFT_CLIENT_ID)!,
      refreshToken,
    },
    {
      id: request.session_id,
      createdAt: request.session_created_at,
      expiresAt: request.expires_at,
    },
  );
  return request;
});

export function routes(): Hono<App> {
  const app = new Hono<App>();
  app.use((c, next) =>
    respond(
      Effect.gen(function* () {
        if (c.req.header("origin") && c.req.header("origin") !== c.env.APP_ORIGIN)
          return yield* new Refused({ status: 403 });
        yield* attempt(() => next());
      }),
    ),
  );
  app.get("/notification-connections", (c) =>
    respond(
      Effect.gen(function* () {
        const { results } = yield* attempt(() =>
          c.env.DB.prepare(
            "SELECT email,provider,status,updated_at AS updatedAt FROM notification_connections WHERE user_id=?",
          )
            .bind(c.var.session.user.id)
            .all<NotificationConnection>(),
        );
        return c.json({
          connections: results,
          providers: {
            gmail: configured(c.env, "gmail"),
            outlook: configured(c.env, "outlook"),
            imap: configured(c.env, "imap"),
          },
        });
      }),
    ),
  );
  app.post(
    "/notification-connections/authorize",
    input("json", S.Struct({ email, returnTo: S.Literals(["web", "desktop", "native"]) }), {
      strict: true,
      invalid: notificationError,
    }),
    (c) =>
      respond(
        Effect.gen(function* () {
          const { email: address, returnTo } = c.req.valid("json");
          const { session } = c.var;
          const linked = yield* attempt(() =>
            c.env.DB.prepare("SELECT provider FROM linked_accounts WHERE user_id=? AND email=?")
              .bind(session.user.id, address)
              .first<{ provider: MailProviderKind }>(),
          );
          if (!linked || linked.provider === "imap") return yield* new Refused({ status: 403 });
          if (!configured(c.env, linked.provider))
            return yield* new Refused({
              status: 503,
              message: "Background notifications are not configured for this provider.",
            });
          const id = crypto.randomUUID();
          const verifier = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
          const challenge = base64url.encode(
            new Uint8Array(
              yield* attempt(() =>
                crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
              ),
            ),
          );
          yield* attempt(() =>
            c.env.DB.batch([
              c.env.DB.prepare(
                "DELETE FROM notification_authorizations WHERE expires_at<? OR (user_id=? AND email=?)",
              ).bind(Date.now(), session.user.id, address),
              c.env.DB.prepare(
                "INSERT INTO notification_authorizations (id,user_id,email,provider,session_id,session_created_at,verifier,return_to,expires_at) VALUES (?,?,?,?,?,?,?,?,?)",
              ).bind(
                id,
                session.user.id,
                address,
                linked.provider,
                session.id,
                session.createdAt,
                verifier,
                returnTo,
                Math.min(Date.now() + 600_000, session.expiresAt),
              ),
            ]),
          );
          const secretKey = yield* stateKey(c.env);
          const state = yield* attempt(() =>
            new SignJWT({ returnTo })
              .setProtectedHeader({ alg: "HS256" })
              .setSubject(session.user.id)
              .setJti(id)
              .setAudience("notification-authorization")
              .setExpirationTime("10m")
              .sign(secretKey),
          );
          const google = linked.provider === "gmail";
          const url = new URL(
            google ? "https://accounts.google.com/o/oauth2/v2/auth" : `${authority}/authorize`,
          );
          url.search = new URLSearchParams({
            client_id: (google ? googleClient(c.env) : c.env.NOTIFICATION_MICROSOFT_CLIENT_ID)!,
            redirect_uri: callback(c.env, linked.provider),
            response_type: "code",
            scope: google
              ? `openid email ${googleScope}`
              : `openid email profile offline_access ${microsoftIdentityScope} ${microsoftScope}`,
            state,
            code_challenge: challenge,
            code_challenge_method: "S256",
            login_hint: address,
            ...(google
              ? { access_type: "offline", include_granted_scopes: "false", prompt: "consent" }
              : { prompt: "consent" }),
          }).toString();
          return c.json({ url: url.toString() });
        }),
      ),
  );
  app.put(
    "/notification-connections/imap",
    input(
      "json",
      S.Struct({
        email,
        password: S.String.check(S.isMinLength(1), S.isMaxLength(4096)),
        settings: requestSettings,
      }),
      { strict: true, invalid: notificationError },
    ),
    (c) =>
      respond(
        Effect.gen(function* () {
          const { email: address, password, settings } = c.req.valid("json");
          const linked = yield* attempt(() =>
            c.env.DB.prepare(
              "SELECT imap FROM linked_accounts WHERE user_id=? AND email=? AND provider='imap'",
            )
              .bind(c.var.session.user.id, address)
              .first<{ imap: string }>(),
          );
          if (!linked) return yield* new Refused({ status: 403 });
          const stored = yield* readImapSettings(yield* evaluate(() => JSON.parse(linked.imap)));
          const supplied = settings;
          if (!sameSettings(stored, supplied))
            return yield* new Refused({
              status: 409,
              message: "Mailbox settings changed. Reconnect the mailbox first.",
            });
          if (
            !allowed(stored.imap.host, stored.imap.port, c.env.NOTIFICATION_IMAP_TEST_TARGET) ||
            (stored.imap.security !== "tls" && stored.imap.security !== "starttls")
          )
            return yield* new Refused({
              status: 400,
              message: "Background notifications require a public IMAP server with TLS.",
            });
          yield* save(
            c.env,
            c.var.session.user.id,
            address,
            { provider: "imap", settings: stored, password },
            c.var.session,
          );
          return c.body(null, 204);
        }),
      ),
  );
  app.delete(
    "/notification-connections/:email",
    input("param", S.Struct({ email }), { invalid: notificationError }),
    (c) =>
      respond(
        Effect.gen(function* () {
          yield* remove(c.env, c.var.session.user.id, c.req.valid("param").email);
          return c.body(null, 204);
        }),
      ),
  );
  return app;
}

export function sameSettings(a: ImapSettings, b: ImapSettings | undefined): boolean {
  return Boolean(
    b &&
    a.username === b.username &&
    (["imap", "smtp"] as const).every((key) => {
      const left = a[key],
        right = b[key];
      return (
        right &&
        left.host.toLowerCase() === right.host.toLowerCase() &&
        left.port === right.port &&
        left.security === right.security
      );
    }),
  );
}

export const callbackResponse = Effect.fnUntraced(function* (
  env: Env,
  state: string,
  code?: string,
): Effect.fn.Return<Response, Error> {
  const secretKey = yield* stateKey(env);
  const verified = yield* attempt(() =>
    jwtVerify(state, secretKey, {
      audience: "notification-authorization",
      algorithms: ["HS256"],
    }),
  ).pipe(Effect.orElseSucceed(() => null));
  if (!verified)
    return new Response("Notification setup expired. Start again in the app.", { status: 400 });
  const success = yield* complete(env, state, code).pipe(
    Effect.as(Boolean(code)),
    Effect.catchTag(
      "NotificationFailure",
      (error) => setupFailed(error),
      () => setupFailed(),
    ),
  );
  function setupFailed(failure?: NotificationFailure) {
    console.warn("Notification setup failed", {
      reason: failure?.reason ?? "unexpected",
      detail: failure?.detail,
    });
    return Effect.succeed(false);
  }
  const returnTo = verified.payload.returnTo;
  // The iPhone app is still Otter Mail.
  const appName = returnTo === "native" ? "Otter Mail" : "Otter";
  const nonce = crypto.randomUUID();
  const status = success ? "success" : "error";
  const message = success
    ? `Background notifications connected. You can return to ${appName}.`
    : `Background notifications were not connected. Return to ${appName} and try again.`;
  const script =
    returnTo === "native"
      ? `location.href='ottermail-notifications://complete?result=${status}'`
      : `if(window.opener){window.opener.postMessage({type:'otter:notification-connected',result:'${status}'},${JSON.stringify(env.APP_ORIGIN)});window.close()}${returnTo === "web" ? `else{location.replace(${JSON.stringify(env.APP_ORIGIN + "/settings/accounts")})}` : ""}`;
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><title>${appName} notifications</title></head><body><p>${message}</p><script nonce="${nonce}">${script}</script></body></html>`,
    {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`,
      },
    },
  );
});

/** Mail's installed clients retain their API and cookies. Browser sign-in uses OIDC. */
import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { Hono } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { createLocalJWKSet, jwtVerify } from "jose";
import { and, eq } from "drizzle-orm";
import { readBrowserBody } from "./browser.ts";
import { createAuth } from "./auth.ts";
import type { App } from "./env.ts";
import { session } from "./schema.ts";

export const idToken = S.Struct({ id_token: S.String });
export const keySet = S.Struct({
  keys: S.mutable(
    S.Array(S.StructWithRest(S.Struct({ kty: S.String }), [S.Record(recordKey, S.Unknown)])),
  ),
});
const readToken = S.decodeUnknownEffect(idToken);
const readKeys = S.decodeUnknownEffect(keySet);

const routes = new Hono<App>();
const stateCookie = (secure: boolean) => `${secure ? "__Host-" : ""}otter-mail-login`;

routes.post("/start", (c) =>
  Effect.runPromise(
    Effect.gen(function* () {
      if (
        c.req.header("origin") !== c.env.APP_ORIGIN &&
        c.req.header("origin") !== c.env.MAIL_AUTH_URL
      )
        return yield* Effect.fail(
          new HTTPException(403, { message: "Start sign-in from Otter Mail." }),
        );
      const raw = yield* attempt(() => c.req.json<unknown>());
      const { callbackURL } = yield* readBrowserBody(raw);
      const callback = yield* evaluate(
        () => new URL(String(callbackURL || c.env.APP_ORIGIN), c.env.APP_ORIGIN),
      );
      if (callback.origin !== c.env.APP_ORIGIN)
        return yield* Effect.fail(new HTTPException(400, { message: "Invalid Mail callback." }));
      const state = crypto.randomUUID();
      const verifier = crypto.randomUUID() + crypto.randomUUID();
      const challenge = new Uint8Array(
        yield* attempt(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
      );
      const encoded = btoa(String.fromCharCode(...challenge))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replaceAll("=", "");
      yield* attempt(() =>
        c.env.DB.batch([
          c.env.DB.prepare("DELETE FROM mail_login WHERE expires_at < ?").bind(Date.now()),
          c.env.DB.prepare(
            "INSERT INTO mail_login (state, verifier, callback, expires_at) VALUES (?, ?, ?, ?)",
          ).bind(state, verifier, callback.toString(), Date.now() + 600_000),
        ]),
      );
      yield* attempt(() =>
        setSignedCookie(
          c,
          stateCookie(c.env.MAIL_AUTH_URL.startsWith("https:")),
          state,
          c.env.BETTER_AUTH_SECRET,
          {
            httpOnly: true,
            secure: c.env.MAIL_AUTH_URL.startsWith("https:"),
            sameSite: "Lax",
            path: "/",
            maxAge: 600,
          },
        ),
      );
      const query = new URLSearchParams({
        client_id: "otter-mail",
        redirect_uri: `${c.env.MAIL_AUTH_URL}/v1/auth/callback/otter`,
        response_type: "code",
        scope: "openid profile email",
        state,
        nonce: state,
        code_challenge: encoded,
        code_challenge_method: "S256",
      });
      return c.json({
        url: `${c.env.BETTER_AUTH_URL}/v1/auth/oauth2/authorize?${query}`,
        redirect: true,
      });
    }),
  ),
);

routes.get("/callback", (c) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const state = c.req.query("state");
      const code = c.req.query("code");
      if (
        !state ||
        !code ||
        (yield* attempt(() =>
          getSignedCookie(
            c,
            c.env.BETTER_AUTH_SECRET,
            stateCookie(c.env.MAIL_AUTH_URL.startsWith("https:")),
          ),
        )) !== state
      )
        return yield* Effect.fail(
          new HTTPException(400, { message: "Sign-in expired. Start again from Mail." }),
        );
      const login = yield* attempt(() =>
        c.env.DB.prepare(
          "DELETE FROM mail_login WHERE state = ? AND expires_at > ? RETURNING verifier, callback",
        )
          .bind(state, Date.now())
          .first<{ verifier: string; callback: string }>(),
      );
      if (!login)
        return yield* Effect.fail(
          new HTTPException(400, { message: "Sign-in expired. Start again from Mail." }),
        );
      deleteCookie(c, stateCookie(c.env.MAIL_AUTH_URL.startsWith("https:")), {
        path: "/",
        secure: c.env.MAIL_AUTH_URL.startsWith("https:"),
      });
      const auth = createAuth(c.env, c.var.db);
      const response = yield* attempt(() =>
        auth.handler(
          new Request(`${c.env.BETTER_AUTH_URL}/v1/auth/oauth2/token`, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              client_id: "otter-mail",
              grant_type: "authorization_code",
              code,
              code_verifier: login.verifier,
              redirect_uri: `${c.env.MAIL_AUTH_URL}/v1/auth/callback/otter`,
            }),
          }),
        ),
      );
      if (!response.ok)
        return yield* Effect.fail(
          new HTTPException(400, { message: "Could not finish sign-in. Try again." }),
        );
      const tokens = yield* attempt(() => response.json());
      const { id_token: token } = yield* readToken(tokens);
      const jwks = yield* attempt(() =>
        auth.handler(new Request(`${c.env.BETTER_AUTH_URL}/v1/auth/jwks`)),
      );
      const rawKeys = yield* attempt(() => jwks.json());
      const keys = yield* readKeys(rawKeys);
      const { payload } = yield* attempt(() =>
        jwtVerify(token, createLocalJWKSet(keys), {
          issuer: `${c.env.BETTER_AUTH_URL}/v1/auth`,
          audience: "otter-mail",
          algorithms: ["RS256"],
        }),
      );
      if (payload.nonce !== state || typeof payload.sid !== "string" || !payload.sub)
        return yield* Effect.fail(new HTTPException(400, { message: "Invalid sign-in." }));
      const { sid, sub } = payload;
      const found = yield* attempt(() =>
        c.var.db.query.session.findFirst({
          where: and(eq(session.id, sid), eq(session.userId, sub)),
        }),
      );
      if (!found || found.expiresAt.getTime() <= Date.now())
        return yield* Effect.fail(new HTTPException(401));
      // The Mail cookie retains its original signature and domain. The session is owned by Accounts.
      const legacy = yield* attempt(() => createAuth(c.env, c.var.db, true).$context);
      const cookie = legacy.authCookies.sessionToken;
      yield* attempt(() =>
        setSignedCookie(c, cookie.name, found.token, c.env.BETTER_AUTH_SECRET, {
          ...cookie.attributes,
          sameSite: "Lax",
          maxAge: Math.floor((found.expiresAt.getTime() - Date.now()) / 1000),
        }),
      );
      return c.redirect(login.callback);
    }),
  ),
);

export default routes;

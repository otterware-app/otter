import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import { WorkerEntrypoint } from "cloudflare:workers";
import type { IdentitySession, MailIdentity as MailIdentityRpc } from "@otter/contracts/identity";
import { getAuthStateVerificationIdentifier } from "better-auth";
import { D1Client } from "@effect/sql-d1/D1Client";

import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { createAuth, signInMethods, type Auth } from "./auth.ts";
import type { App, Env } from "./env.ts";
import identity from "./identity.ts";
import mail from "./mail.ts";
import { favicon } from "./page.ts";

import { openDb, runDb } from "./store.ts";
import {
  readBrowserBody,
  readAdditionalData,
  configuredHosts,
  continueLogout,
  endSession,
  logoutDestination,
  mailHosts,
  requireOrigin,
} from "./browser.ts";

const app = new Hono<App>();
// Before the middleware: a static file, cached, that needs no database.
app.get("/favicon.svg", (c) =>
  c.body(favicon, 200, {
    "Content-Type": "image/svg+xml",
    "Cache-Control": "public, max-age=86400",
  }),
);
app.use((c, next) =>
  runDb(
    c.env,
    Effect.gen(function* () {
      if (c.env.MAINTENANCE === "true" && c.req.path !== "/health") {
        c.header("Retry-After", "60");
        return c.json({ error: "Account maintenance in progress. Please try again shortly." }, 503);
      }
      const db = openDb(c.env, yield* D1Client);
      c.set("db", db);
      c.set("auth", createAuth(c.env, db, new URL(c.req.url).origin === c.env.MAIL_AUTH_URL));
      c.header("Cache-Control", "no-store");
      c.header("Referrer-Policy", "no-referrer");
      yield* attempt(() => next());
    }),
  ),
);
app.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  console.error("Accounts request failed", error);
  return c.json({ error: "Something went wrong." }, 500);
});
app.get("/", (c) => c.redirect("/otter/account"));
app.get("/health", (c) => c.json({ service: "otter-accounts" }));
app.route("/otter", identity);
app.route("/mail", mail);
app.on(["GET", "POST"], "/v1/auth/*", (c) =>
  c.var.db.run(
    Effect.gen(function* () {
      const url = new URL(c.req.url);
      const legacy = url.origin === c.env.MAIL_AUTH_URL;
      const response =
        (legacy && (yield* legacyAuth(c, url))) || (yield* socialSignIn(c, url, legacy));
      return response || (yield* attempt(() => c.var.auth.handler(c.req.raw)));
    }),
  ),
);

const legacyAuth = Effect.fnUntraced(function* (c: Context<App>, url: URL) {
  switch (`${c.req.method} ${url.pathname}`) {
    case "POST /v1/auth/browser-sign-out/start":
      yield* requireOrigin(c, [c.env.APP_ORIGIN]);
      return continueLogout(c, `${c.env.BETTER_AUTH_URL}/otter/sign-out`, "mail");
    case "POST /v1/auth/browser-sign-out":
      return yield* signOutOfMailHost(c, url);
  }
  switch (url.pathname) {
    case "/v1/auth/callback/google":
      return yield* returnToHostWithStateCookie(c, url);
    case "/v1/auth/callback/otter":
      return yield* attempt(async () =>
        app.fetch(
          new Request(`${c.env.MAIL_AUTH_URL}/mail/callback${url.search}`, c.req.raw),
          c.env,
          c.executionCtx,
        ),
      );
  }
});

const signOutOfMailHost = Effect.fnUntraced(function* (c: Context<App>, url: URL) {
  const hosts = mailHosts(c.env);
  yield* requireOrigin(c, [c.env.BETTER_AUTH_URL, ...hosts]);
  const destination = yield* logoutDestination(c);
  yield* endSession(c);
  const nextHost = hosts[hosts.indexOf(url.origin) + 1];
  const next = nextHost
    ? `${nextHost}/v1/auth/browser-sign-out`
    : `${c.env.DRIVE_ORIGIN}/api/auth/browser-sign-out`;
  return continueLogout(c, next, destination);
});

const readVerification = S.decodeUnknownEffect(
  S.Array(S.Struct({ value: S.fromJsonString(S.Json), expires_at: S.Number })),
);
const readState = S.decodeUnknownOption(S.Struct({ otterAccounts: S.optional(S.Unknown) }));

const returnToHostWithStateCookie = Effect.fnUntraced(function* (c: Context<App>, url: URL) {
  const identifier = url.searchParams.get("state");
  if (identifier === null) return undefined;
  const sql = yield* D1Client;
  const [state] = yield* readVerification(
    yield* sql`SELECT value,expires_at FROM verification WHERE identifier=${getAuthStateVerificationIdentifier(identifier)} LIMIT 1`,
  );
  if (!state || state.expires_at <= Date.now()) return;
  const raw = state.value;
  if (Option.getOrUndefined(readState(raw))?.otterAccounts === true)
    return c.redirect(`${c.env.BETTER_AUTH_URL}${url.pathname}${url.search}`);
});

const SIGN_IN = "/v1/auth/sign-in/social";
const LINK = "/v1/auth/link-social";

const socialSignIn = Effect.fnUntraced(function* (
  c: Context<App>,
  { pathname }: URL,
  legacy: boolean,
) {
  const isSocial = pathname === SIGN_IN || pathname === LINK;
  if (c.req.method !== "POST" || !isSocial) return undefined;
  const raw = yield* attempt(() => c.req.json<unknown>());
  const body = yield* readBrowserBody(raw);
  const startsInBrowser = pathname === SIGN_IN && !body.idToken;
  if (legacy && startsInBrowser)
    return yield* attempt(async () =>
      app.fetch(
        new Request(`${c.env.MAIL_AUTH_URL}/mail/start`, {
          method: "POST",
          headers: c.req.raw.headers,
          body: JSON.stringify(body),
        }),
        c.env,
        c.executionCtx,
      ),
    );
  const additionalData = {
    ...Option.getOrUndefined(readAdditionalData(body.additionalData)),
    otterAccounts: !legacy,
  };
  return yield* attempt(() =>
    c.var.auth.handler(
      new Request(c.req.raw, { method: "POST", body: JSON.stringify({ ...body, additionalData }) }),
    ),
  );
});

app.get("/.well-known/*", (c) => Effect.runPromise(attempt(() => c.var.auth.handler(c.req.raw))));

/** The env as a Mail relay host listed in MAIL_HOSTS sees it: its own callbacks, web app and cookies. */
function forMailHost(env: Env, origin: string): Env {
  const host = configuredHosts(env)[origin];
  if (!host) return env;
  return {
    ...env,
    MAIL_AUTH_URL: origin,
    MAIL_PRIMARY_URL: env.MAIL_AUTH_URL,
    APP_ORIGIN: host.app,
    COOKIE_DOMAIN: host.cookieDomain,
  };
}

/**
 * Better Auth seeds its OAuth resources when an instance starts, a D1 read. Mail checks a
 * session on every relay request, so its instance lives as long as the isolate. It is kept
 * only once started: its start is a promise of the request that made it, which never settles
 * for another request if that one ends first (a relay client hanging up).
 */
const sessionAuths = new WeakMap<Env, Auth>();
const sessionAuth = Effect.fnUntraced(function* (env: Env) {
  const kept = sessionAuths.get(env);
  if (kept) return kept;
  const created = createAuth(env, openDb(env), true);
  yield* attempt(() => created.$context);
  sessionAuths.set(env, created);
  return created;
});

/** Only Mail's private service binding reaches legacy hosts and session RPC. */
export class MailIdentity extends WorkerEntrypoint<Env> implements MailIdentityRpc {
  override fetch(request: Request) {
    return Effect.runPromise(
      attempt(async () => {
        const incoming = new URL(request.url);
        const env = forMailHost(this.env, incoming.origin);
        if (env === this.env) {
          const canonical = new URL(this.env.MAIL_AUTH_URL);
          incoming.protocol = canonical.protocol;
          incoming.host = canonical.host;
        }
        return app.fetch(new Request(incoming, request), env, this.ctx);
      }),
    );
  }
  /** The session, with how its user can sign in: `user.signInMethods`. */
  getSession(headers: Record<string, string>): Promise<IdentitySession | null> {
    const { env } = this;
    return runDb(
      env,
      Effect.gen(function* () {
        if (env.MAINTENANCE === "true")
          return yield* Effect.fail(new Error("Accounts maintenance in progress."));
        const auth = yield* sessionAuth(env);
        const found = yield* attempt(() => auth.api.getSession({ headers: new Headers(headers) }));
        if (!found) return found;
        return {
          ...found,
          user: {
            ...found.user,
            signInMethods: yield* signInMethods(found.user.id),
          },
        };
      }),
    );
  }
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    // Internal Mail routes cannot be reached through the Accounts public host.
    if (new URL(request.url).pathname.startsWith("/mail/"))
      return new Response(null, { status: 404 });
    return app.fetch(request, env, ctx);
  },
};

import { HTTPException } from "hono/http-exception";
import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { mailboxRoutes } from "./mailbox-routes.ts";
import { providerRoutes } from "./provider-routes.ts";
import { accountRoutes } from "./account-routes.ts";
import { deviceRoutes } from "./device-routes.ts";
import { syncRoutes } from "./sync-routes.ts";
import { realtimeRoutes } from "./realtime-routes.ts";
import { pushRoutes } from "./push-routes.ts";
export type { App, Env } from "./env.ts";
import { zValidator } from "@hono/zod-validator";
import * as Sentry from "@sentry/cloudflare";
import { WorkerEntrypoint } from "cloudflare:workers";
import { Hono } from "hono";
import { setSignedCookie } from "hono/cookie";
import { cors } from "hono/cors";

import { z } from "zod";
import { type AgentPointer } from "@otter/contracts/relay";
import type { IdentityLifecycle as IdentityLifecycleRpc } from "@otter/contracts/identity";
import { createAuth } from "./auth.ts";
import * as agentChannels from "./agent-channels.ts";
import identity from "./identity.ts";
import * as store from "./store.ts";
import * as push from "./push.ts";
import * as notificationConnections from "./notification-connections.ts";
import { errorReports } from "./error-reports.ts";
import { NotificationMailbox as NotificationMailboxObject } from "./notification-mailbox.ts";
import * as apns from "./apns.ts";
import { forHost } from "./hosts.ts";
import { deliverAgentPush, UserHub as UserHubObject } from "./user-hub.ts";
import { type App, type Env } from "./env.ts";
import { respond, Refused, demoOnly, mailbox, rejectInvalid, hub } from "./route-input.ts";

export const UserHub = Sentry.instrumentDurableObjectWithSentry(errorReports, UserHubObject);

export const NotificationMailbox = Sentry.instrumentDurableObjectWithSentry(
  errorReports,
  NotificationMailboxObject,
);

const app = new Hono<App>();

app.use((c, next) =>
  respond(
    Effect.gen(function* () {
      c.env = yield* evaluate(() => forHost(c.env, c.req.url));
      yield* attempt(() => next());
    }),
  ),
);

app.use("/v1/*", (c, next) =>
  cors({ origin: c.env.APP_ORIGIN, credentials: true, maxAge: 86_400 })(c, next),
);

app.use((c, next) =>
  respond(
    Effect.gen(function* () {
      if (c.env.IDENTITY_MODE === "paused" && !c.req.path.startsWith("/push/")) {
        c.header("Retry-After", "60");
        return c.json({ error: "Account maintenance in progress. Please try again shortly." }, 503);
      }
      if (
        c.env.IDENTITY_MODE === "accounts" &&
        (c.req.path.startsWith("/v1/auth/") ||
          c.req.path.startsWith("/.well-known/") ||
          c.req.path.startsWith("/otter/"))
      ) {
        if (!c.env.ACCOUNTS) return c.json({ error: "Accounts is unavailable." }, 503);
        if (c.req.path.startsWith("/otter/"))
          return c.redirect(
            `${c.env.ACCOUNTS_ORIGIN}${c.req.path}${new URL(c.req.url).search}`,
            307,
          );
        return yield* attempt(() => c.env.ACCOUNTS!.fetch(c.req.raw));
      }
      const db = store.openDb(c.env.DB);
      c.set("db", db);
      c.set("auth", createAuth(c.env, db));
      yield* attempt(() => next());
    }),
  ),
);

app.onError((err, c) => {
  if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
  console.error("Unhandled error", err);
  Sentry.captureException(err);
  return c.json({ error: "Something went wrong." }, 500);
});

app.notFound((c) => c.json({ error: "Not found." }, 404));

app.get("/", (c) => c.text("Otter relay\n"));

app.get("/v1/notifications/callback", (c) =>
  respond(
    Effect.gen(function* () {
      const { state, code, error } = c.req.query();
      if (!state) return c.text("Start notification setup in the app.", 400);
      return yield* notificationConnections.callbackResponse(
        c.env,
        state,
        error ? undefined : code,
      );
    }),
  ),
);

// Reuse Google's registered redirect. A separate state key/audience distinguishes the limited notification grant.
app.get("/v1/gmail/callback", (c, next) =>
  respond(
    Effect.gen(function* () {
      const { state, code, error } = c.req.query();
      if (state && (yield* notificationConnections.isAuthorizationState(c.env, state))) {
        return yield* notificationConnections.callbackResponse(
          c.env,
          state,
          error ? undefined : code,
        );
      }
      yield* attempt(() => next());
    }),
  ),
);

app.post("/v1/auth/browser-sign-out/start", (c) =>
  respond(
    Effect.gen(function* () {
      if (c.req.header("origin") !== c.env.APP_ORIGIN) return yield* new Refused({ status: 403 });
      const headers = new Headers(c.req.raw.headers);
      headers.set("content-type", "application/json");
      headers.delete("content-length");
      headers.delete("authorization");
      const result = yield* attempt(() =>
        c.var.auth.handler(
          new Request(new URL("/v1/auth/sign-out", c.req.url), {
            method: "POST",
            headers,
            body: "{}",
          }),
        ),
      );
      if (!result.ok)
        return yield* new Refused({ status: 502, message: "Could not sign out. Try again." });
      for (const cookie of result.headers.getSetCookie())
        c.header("Set-Cookie", cookie, { append: true });
      c.header("Cache-Control", "no-store");
      return c.redirect(c.env.APP_ORIGIN, 303);
    }),
  ),
);

app.on(["GET", "POST"], "/v1/auth/*", (c) => respond(attempt(() => c.var.auth.handler(c.req.raw))));

app.post(
  "/v1/dev/session",
  demoOnly,
  zValidator("json", z.object({ email: mailbox }), rejectInvalid),
  (c) =>
    respond(
      Effect.gen(function* () {
        const { email } = c.req.valid("json");
        const ctx = yield* attempt(() => c.var.auth.$context);
        const user =
          (yield* attempt(() => ctx.internalAdapter.findUserByEmail(email)))?.user ??
          (yield* attempt(() =>
            ctx.internalAdapter.createUser(
              { email, name: email, emailVerified: true },
              { method: "admin" },
            ),
          ));
        const session = yield* attempt(() => ctx.internalAdapter.createSession(user.id, false));
        const cookie = ctx.authCookies.sessionToken;
        yield* attempt(() =>
          setSignedCookie(c, cookie.name, session.token, ctx.secret, {
            path: "/",
            httpOnly: true,
            sameSite: "Lax",
            maxAge: cookie.attributes.maxAge,
          }),
        );
        // The iPhone apps sign in with a bearer token, not the cookie.
        return c.json({ email, token: session.token });
      }),
    ),
);

app.get("/.well-known/*", (c) => respond(attempt(() => c.var.auth.handler(c.req.raw))));

app.route("/otter", identity);

const authed = new Hono<App>();

authed.use((c, next) =>
  respond(
    Effect.gen(function* () {
      const central = c.env.IDENTITY_MODE === "accounts";
      const found = central
        ? yield* attempt(async () =>
            c.env.ACCOUNTS?.getSession(Object.fromEntries(c.req.raw.headers)),
          )
        : yield* attempt(() => c.var.auth.api.getSession({ headers: c.req.raw.headers }));
      if (!found) return yield* new Refused({ status: 401, message: "Not signed in." });
      const { session, user } = found;
      if (central) yield* store.ensureUser(c.env.DB, user);
      Sentry.setUser({ id: user.id, email: user.email, username: user.name || undefined });
      c.set("session", {
        id: session.id,
        token: session.token,
        expiresAt: session.expiresAt.getTime(),
        createdAt: session.createdAt.getTime(),
        user: {
          id: user.id,
          email: user.email,
          name: user.name || null,
          picture: user.image ?? null,
          ...("signInMethods" in user ? { signInMethods: user.signInMethods } : {}),
        },
      });
      yield* attempt(() => next());
    }),
  ),
);

authed.route("/", notificationConnections.routes());

authed.route("/", agentChannels.routes());

authed.route("/", providerRoutes);
authed.route("/", accountRoutes);
authed.route("/", deviceRoutes);
authed.route("/", mailboxRoutes);
authed.route("/", syncRoutes);
authed.route("/", realtimeRoutes);
app.route("/v1", authed);

/** Tells the account's Otter Agents iPhones too, when no active computer handles it or the chat started on phone. */
const notifyAgentDevices = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  pointer: AgentPointer,
): Effect.fn.Return<void, Error> {
  if (!apns.configured(env)) return;
  const decision = yield* attempt(() => hub(env, userId).routeAgentPush(userId, pointer));
  if (decision !== "push") return;
  yield* deliverAgentPush(
    env,
    userId,
    pointer,
    yield* attempt(() => hub(env, userId).notificationModes(userId)),
  );
});

app.route(
  "/",
  agentChannels.gatewayRoutes(
    (env, userId, pointer) => hub(env, userId).publish({ type: "agent", email: "", pointer }),
    notifyAgentDevices,
  ),
);

app.route("/", pushRoutes);

/** Account lifecycle calls are private Worker RPC, never public HTTP routes. */

export class IdentityLifecycle extends WorkerEntrypoint<Env> implements IdentityLifecycleRpc {
  disconnect(userId: string, sessionId?: string) {
    return Effect.runPromise(this.revoke(userId, sessionId));
  }
  private revoke(userId: string, sessionId?: string) {
    return Effect.gen({ self: this }, function* () {
      yield* push.remove(this.env, userId, sessionId, true);
      yield* attempt(() => hub(this.env, userId).disconnect(sessionId));
    });
  }
  deleteUser(userId: string) {
    return Effect.runPromise(
      Effect.gen({ self: this }, function* () {
        yield* attempt(() =>
          this.env.DB.batch([
            this.env.DB.prepare("INSERT OR IGNORE INTO deleted_identity (user_id) VALUES (?)").bind(
              userId,
            ),
            this.env.DB.prepare("DELETE FROM user WHERE id = ?").bind(userId),
          ]),
        );
        yield* this.revoke(userId);
      }),
    );
  }
}

export default Sentry.withSentry(errorReports, app);

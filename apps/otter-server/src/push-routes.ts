import * as Option from "effect/Option";
import * as G from "effect/SchemaGetter";
import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { deliverToAll } from "./delivery.ts";
import { Hono, type MiddlewareHandler } from "hono";

import * as Sentry from "@sentry/cloudflare";
import { bearerAuth } from "hono/bearer-auth";
import * as S from "effect/Schema";
import { type RelayEvent } from "@otter/contracts/relay";
import { googleKeys } from "./auth.ts";
import { retryingReset } from "./durable-objects.ts";
import { remoteKeys, verifyGoogleJwt } from "@otter/shared/google-jwt";
import { errors, jwtVerify } from "jose";
import * as outlook from "./outlook.ts";
import * as calendarPush from "./calendar-push.ts";
import * as store from "./store.ts";
import * as notificationConnections from "./notification-connections.ts";
import { log } from "./log.ts";
import { type Env, type App } from "./env.ts";
import { input, respond, hub, mailbox } from "./route-input.ts";
export const pushRoutes = new Hono<App>();

/** A provider's push, sent on to the devices of everyone who linked the mailbox; `then` runs after, per user. */
const fanOut = Effect.fnUntraced(function* (
  env: Env,
  provider: "gmail" | "outlook",
  event: Extract<RelayEvent, { email: string }>,
  users: string[],
  then?: (userId: string) => Effect.Effect<unknown, Error>,
): Effect.fn.Return<void, Error> {
  const fields = { provider, kind: event.type, email: event.email };
  log("push.received", { ...fields, userIds: users });
  yield* attempt((signal) =>
    Sentry.startSpan(
      { name: "push.fanout", op: "push.fanout", attributes: { provider, kind: event.type } },
      () =>
        Effect.runPromise(
          deliverToAll(
            users,
            Effect.fnUntraced(function* (userId) {
              const devices = yield* retryingReset(
                () => hub(env, userId),
                (target) => target.publish(event),
              );
              log("push.fanout", { ...fields, userId, devices });
              if (then) yield* then(userId);
            }),
          ),
          { signal },
        ),
    ),
  );
});

/**
 * Otter Drive saying it changed for these Otter accounts (a document added, renamed, moved,
 * shared…), signed with Drive's own key, published at its /api/auth/jwks: each of their devices
 * hears `drive` and refreshes what it shows. It says nothing of what changed.
 */

const driveChange = S.Struct({
  event: S.Literal("otter.drive.changed"),
  users: S.Array(S.String.check(S.isMinLength(1), S.isMaxLength(200))).check(
    S.isMinLength(1),
    S.isMaxLength(1000),
  ),
});
const readDriveChange = S.decodeUnknownResult(driveChange);

pushRoutes.post("/push/drive", (c) =>
  respond(
    c,
    Effect.gen(function* () {
      const token = /^Bearer (.+)$/.exec(c.req.header("authorization") ?? "")?.[1];
      if (!token) return c.body(null, 401);
      const verified = yield* attempt(() =>
        jwtVerify(token, remoteKeys(`${c.env.DRIVE_ORIGIN}/api/auth/jwks`), {
          issuer: c.env.DRIVE_ORIGIN,
          audience: "otter-relay",
          algorithms: ["RS256"],
          requiredClaims: ["exp", "iat"],
          maxTokenAge: "2m",
          clockTolerance: 5,
        }),
      ).pipe(
        Effect.catch((err) =>
          err instanceof errors.JOSEError ? Effect.succeed(null) : Effect.fail(err),
        ),
      );
      if (!verified) return c.body(null, 401);
      const parsed = readDriveChange(verified.payload);
      if (parsed._tag === "Failure") return c.body(null, 400);
      const event = { type: "drive", email: "" } satisfies RelayEvent;
      yield* deliverToAll([...new Set(parsed.success.users)], (userId) =>
        retryingReset(
          () => hub(c.env, userId),
          (target) => target.publish(event),
        ),
      );
      log("push.drive", { users: parsed.success.users.length });
      return c.body(null, 204);
    }),
  ),
);

const graphNotifications = S.Struct({
  value: S.Unknown.pipe(
    S.decode({
      decode: G.transform((value) => (Array.isArray(value) ? value.slice(0, 100) : [])),
      encode: G.passthrough(),
    }),
    S.decodeTo(
      S.Array(
        S.NullOr(S.Struct({ clientState: S.String })).pipe(
          S.catchDecoding(() => Effect.succeed(Option.some(null))),
        ),
      ),
    ),
    S.withDecodingDefaultType(Effect.sync(() => [])),
  ),
});
const readGraphNotifications = S.decodeUnknownOption(graphNotifications);

const pubsub = S.Struct({ message: S.Struct({ data: S.String }) });
const readPubsub = S.decodeUnknownOption(pubsub);

const gmailNotification = S.Struct({
  emailAddress: mailbox,
  historyId: S.Union([S.String, S.Natural]).pipe(
    S.decodeTo(S.String.check(S.isPattern(/^\d{1,20}$/)), {
      decode: G.transform(String),
      encode: G.passthroughSubtype(),
    }),
  ),
});
const readGmailNotification = S.decodeUnknownResult(gmailNotification);

/**
 * Pub/Sub push of a Gmail notification (`{ emailAddress, historyId }`), sent
 * on to every device of everyone who linked that address. Anything else is
 * acknowledged and dropped: Pub/Sub would only redeliver it.
 */
pushRoutes.post(
  "/push/gmail",
  bearerAuth({
    verifyToken: (token, c) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const env = c.env as Env;
          const claims = yield* verifyGoogleJwt(token, env.PUSH_AUDIENCE, googleKeys(env)).pipe(
            Effect.catchTag("InvalidTokenError", () => Effect.succeed(null)),
          );
          return claims !== null && claims.email === env.PUSH_SERVICE_ACCOUNT;
        }),
      ),
  }),
  (c) =>
    respond(
      c,
      Effect.gen(function* () {
        const body = Option.getOrUndefined(
          readPubsub(yield* attempt(() => c.req.json()).pipe(Effect.orElseSucceed(() => null))),
        );
        let data: unknown = null;
        try {
          data = JSON.parse(
            atob((body?.message?.data ?? "").replaceAll("-", "+").replaceAll("_", "/")),
          );
        } catch {
          // not a Gmail notification
        }
        const parsed = readGmailNotification(data);
        if (parsed._tag === "Failure") return c.body(null, 204);

        const email = parsed.success.emailAddress.toLowerCase();
        const event = {
          type: "mail",
          email,
          historyId: parsed.success.historyId,
        } satisfies RelayEvent;
        const users = yield* store.usersWithMailbox(email, "gmail");
        yield* fanOut(c.env, "gmail", event, users, (userId) =>
          retryingReset(
            () => hub(c.env, userId),
            (target) => target.queuePush(userId, email, parsed.success.historyId),
          ),
        );
        return c.body(null, 204);
      }),
    ),
);

const pushMailbox = input("param", S.Struct({ email: mailbox }), {
  invalid: () => new Response(null, { status: 202 }),
});
const graphValidation: MiddlewareHandler<App> = async (c, next) => {
  const token = c.req.query("validationToken");
  if (token === undefined) return next();
  c.header("X-Content-Type-Options", "nosniff");
  return c.text(token);
};

/**
 * Microsoft Graph's change notifications for an Outlook mailbox (a
 * subscription a device made with `/v1/outlook/watch`'s answer), sent on as
 * a `mail` event to every device of everyone who linked it as Outlook. Only
 * notifications carrying the mailbox's clientState count; everything is
 * acknowledged (202), or Graph would retry it for hours.
 */
pushRoutes.post("/push/outlook/:email", pushMailbox, graphValidation, (c) =>
  respond(
    c,
    Effect.gen(function* () {
      const { email } = c.req.valid("param");
      const notifications =
        Option.getOrUndefined(
          readGraphNotifications(
            yield* attempt(() => c.req.json()).pipe(Effect.orElseSucceed(() => null)),
          ),
        )?.value ?? [];
      let genuine = false;
      for (const note of notifications) {
        const state = note?.clientState;
        if (typeof state === "string" && (yield* outlook.checkClientState(c.env, email, state))) {
          genuine = true;
          break;
        }
      }
      if (!genuine) return c.body(null, 202);

      const event = { type: "mail", email, historyId: "" } satisfies RelayEvent;
      const users = yield* store.usersWithMailbox(email, "outlook");
      yield* fanOut(c.env, "outlook", event, users, (userId) =>
        retryingReset(
          () => notificationConnections.watcher(c.env, userId, email),
          (watcher) => watcher.changed(),
        ),
      );
      return c.body(null, 202);
    }),
  ),
);

/**
 * A mailbox's calendar changed: Google's push channel (its token in `X-Goog-Channel-Token`)
 * or Graph's subscription (its clientState), made with `/v1/calendar/watch`'s answer. Sent on
 * as a `calendar` event to every device of everyone who linked the mailbox with that provider,
 * which syncs it. Everything is acknowledged, or Google and Graph would retry it.
 */
pushRoutes.post("/push/calendar/:email", pushMailbox, graphValidation, (c) =>
  respond(
    c,
    Effect.gen(function* () {
      const { email } = c.req.valid("param");
      const channelToken = c.req.header("X-Goog-Channel-Token");
      let provider: "gmail" | "outlook" | null = null;
      if (channelToken !== undefined) {
        // A channel's first message only says it's open.
        const opened = c.req.header("X-Goog-Resource-State") === "sync";
        if (
          !opened &&
          (yield* calendarPush.checkCalendarToken(c.env, "gmail", email, channelToken))
        )
          provider = "gmail";
      } else {
        const notifications =
          Option.getOrUndefined(
            readGraphNotifications(
              yield* attempt(() => c.req.json()).pipe(Effect.orElseSucceed(() => null)),
            ),
          )?.value ?? [];
        for (const note of notifications) {
          const state = note?.clientState;
          if (
            typeof state === "string" &&
            (yield* calendarPush.checkCalendarToken(c.env, "outlook", email, state))
          ) {
            provider = "outlook";
            break;
          }
        }
      }
      const status = channelToken !== undefined ? 200 : 202;
      if (!provider) return c.body(null, status);

      const event = { type: "calendar", email } satisfies RelayEvent;
      const users = yield* store.usersWithMailbox(email, provider);
      yield* fanOut(c.env, provider, event, users);
      return c.body(null, status);
    }),
  ),
);

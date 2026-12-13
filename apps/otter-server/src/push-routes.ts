import * as Effect from "effect/Effect";
import { deliverToAll } from "./delivery.ts";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import * as Sentry from "@sentry/cloudflare";
import { bearerAuth } from "hono/bearer-auth";
import { z } from "zod";
import { type RelayEvent } from "@otter/contracts/relay";
import { googleKeys } from "./auth.ts";
import { retryingReset } from "./durable-objects.ts";
import { InvalidTokenError, remoteKeys, verifyGoogleJwt } from "@otter/shared/google-jwt";
import { errors, jwtVerify, type JWTPayload } from "jose";
import * as outlook from "./outlook.ts";
import * as calendarPush from "./calendar-push.ts";
import * as store from "./store.ts";
import * as notificationConnections from "./notification-connections.ts";
import { log } from "./log.ts";
import { type Env, type App } from "./env.ts";
import { hub, mailbox } from "./route-input.ts";
export const pushRoutes = new Hono<App>();

/** A provider's push, sent on to the devices of everyone who linked the mailbox; `then` runs after, per user. */
async function fanOut(
  env: Env,
  provider: "gmail" | "outlook",
  event: Extract<RelayEvent, { email: string }>,
  users: string[],
  then?: (userId: string) => Promise<unknown>,
): Promise<void> {
  const fields = { provider, kind: event.type, email: event.email };
  log("push.received", { ...fields, userIds: users });
  await Sentry.startSpan(
    { name: "push.fanout", op: "push.fanout", attributes: { provider, kind: event.type } },
    () =>
      Effect.runPromise(
        deliverToAll(users, async (userId) => {
          const devices = await retryingReset(
            () => hub(env, userId),
            (target) => target.publish(event),
          );
          log("push.fanout", { ...fields, userId, devices });
          await then?.(userId);
        }),
      ),
  );
}

/**
 * Otter Drive saying it changed for these Otter accounts (a document added, renamed, moved,
 * shared…), signed with Drive's own key, published at its /api/auth/jwks: each of their devices
 * hears `drive` and refreshes what it shows. It says nothing of what changed.
 */
const driveChange = z.object({
  event: z.literal("otter.drive.changed"),
  users: z.array(z.string().min(1).max(200)).min(1).max(1000),
});

pushRoutes.post("/push/drive", async (c) => {
  const token = /^Bearer (.+)$/.exec(c.req.header("authorization") ?? "")?.[1];
  if (!token) return c.body(null, 401);
  let claims: JWTPayload;
  try {
    ({ payload: claims } = await jwtVerify(
      token,
      remoteKeys(`${c.env.DRIVE_ORIGIN}/api/auth/jwks`),
      {
        issuer: c.env.DRIVE_ORIGIN,
        audience: "otter-relay",
        algorithms: ["RS256"],
        requiredClaims: ["exp", "iat"],
        maxTokenAge: "2m",
        clockTolerance: 5,
      },
    ));
  } catch (err) {
    if (err instanceof errors.JOSEError) return c.body(null, 401);
    throw err;
  }
  const parsed = driveChange.safeParse(claims);
  if (!parsed.success) return c.body(null, 400);
  const event = { type: "drive", email: "" } satisfies RelayEvent;
  await Effect.runPromise(
    deliverToAll([...new Set(parsed.data.users)], (userId) =>
      retryingReset(
        () => hub(c.env, userId),
        (target) => target.publish(event),
      ),
    ),
  );
  log("push.drive", { users: parsed.data.users.length });
  return c.body(null, 204);
});

const gmailNotification = z.object({
  emailAddress: mailbox,
  historyId: z
    .union([z.string(), z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)])
    .transform(String)
    .pipe(z.string().regex(/^\d{1,20}$/)),
});

/**
 * Pub/Sub push of a Gmail notification (`{ emailAddress, historyId }`), sent
 * on to every device of everyone who linked that address. Anything else is
 * acknowledged and dropped: Pub/Sub would only redeliver it.
 */
pushRoutes.post(
  "/push/gmail",
  bearerAuth({
    verifyToken: async (token, c) => {
      const env = c.env as Env;
      try {
        const claims = await verifyGoogleJwt(token, env.PUSH_AUDIENCE, googleKeys(env));
        return claims.email === env.PUSH_SERVICE_ACCOUNT;
      } catch (err) {
        if (err instanceof InvalidTokenError) return false;
        throw err;
      }
    },
  }),
  async (c) => {
    const body = (await c.req.json().catch(() => null)) as { message?: { data?: string } } | null;
    let data: unknown = null;
    try {
      data = JSON.parse(
        atob((body?.message?.data ?? "").replaceAll("-", "+").replaceAll("_", "/")),
      );
    } catch {
      // not a Gmail notification
    }
    const parsed = gmailNotification.safeParse(data);
    if (!parsed.success) return c.body(null, 204);

    const email = parsed.data.emailAddress.toLowerCase();
    const event = { type: "mail", email, historyId: parsed.data.historyId } satisfies RelayEvent;
    const users = await store.usersWithMailbox(c.var.db, email, "gmail");
    await fanOut(c.env, "gmail", event, users, (userId) =>
      retryingReset(
        () => hub(c.env, userId),
        (target) => target.queuePush(userId, email, parsed.data.historyId),
      ),
    );
    return c.body(null, 204);
  },
);

/**
 * Microsoft Graph's change notifications for an Outlook mailbox (a
 * subscription a device made with `/v1/outlook/watch`'s answer), sent on as
 * a `mail` event to every device of everyone who linked it as Outlook. Only
 * notifications carrying the mailbox's clientState count; everything is
 * acknowledged (202), or Graph would retry it for hours.
 */
pushRoutes.post(
  "/push/outlook/:email",
  zValidator("param", z.object({ email: mailbox }), (result, c) => {
    if (!result.success) return c.body(null, 202);
  }),
  async (c) => {
    const validationToken = c.req.query("validationToken");
    if (validationToken !== undefined) {
      c.header("X-Content-Type-Options", "nosniff");
      return c.text(validationToken);
    }
    const { email } = c.req.valid("param");
    const body = (await c.req.json().catch(() => null)) as { value?: unknown } | null;
    const notifications = Array.isArray(body?.value) ? (body.value as unknown[]) : [];
    let genuine = false;
    for (const note of notifications.slice(0, 100)) {
      const state = (note as { clientState?: unknown } | null)?.clientState;
      if (typeof state === "string" && (await outlook.checkClientState(c.env, email, state))) {
        genuine = true;
        break;
      }
    }
    if (!genuine) return c.body(null, 202);

    const event = { type: "mail", email, historyId: "" } satisfies RelayEvent;
    const users = await store.usersWithMailbox(c.var.db, email, "outlook");
    await fanOut(c.env, "outlook", event, users, (userId) =>
      retryingReset(
        () => notificationConnections.watcher(c.env, userId, email),
        (watcher) => watcher.changed(),
      ),
    );
    return c.body(null, 202);
  },
);

/**
 * A mailbox's calendar changed: Google's push channel (its token in `X-Goog-Channel-Token`)
 * or Graph's subscription (its clientState), made with `/v1/calendar/watch`'s answer. Sent on
 * as a `calendar` event to every device of everyone who linked the mailbox with that provider,
 * which syncs it. Everything is acknowledged, or Google and Graph would retry it.
 */
pushRoutes.post(
  "/push/calendar/:email",
  zValidator("param", z.object({ email: mailbox }), (result, c) => {
    if (!result.success) return c.body(null, 202);
  }),
  async (c) => {
    const validationToken = c.req.query("validationToken");
    if (validationToken !== undefined) {
      c.header("X-Content-Type-Options", "nosniff");
      return c.text(validationToken);
    }
    const { email } = c.req.valid("param");
    const channelToken = c.req.header("X-Goog-Channel-Token");
    let provider: "gmail" | "outlook" | null = null;
    if (channelToken !== undefined) {
      // A channel's first message only says it's open.
      const opened = c.req.header("X-Goog-Resource-State") === "sync";
      if (!opened && (await calendarPush.checkCalendarToken(c.env, "gmail", email, channelToken)))
        provider = "gmail";
    } else {
      const body = (await c.req.json().catch(() => null)) as { value?: unknown } | null;
      const notifications = Array.isArray(body?.value) ? (body.value as unknown[]) : [];
      for (const note of notifications.slice(0, 100)) {
        const state = (note as { clientState?: unknown } | null)?.clientState;
        if (
          typeof state === "string" &&
          (await calendarPush.checkCalendarToken(c.env, "outlook", email, state))
        ) {
          provider = "outlook";
          break;
        }
      }
    }
    const status = channelToken !== undefined ? 200 : 202;
    if (!provider) return c.body(null, status);

    const event = { type: "calendar", email } satisfies RelayEvent;
    const users = await store.usersWithMailbox(c.var.db, email, provider);
    await fanOut(c.env, provider, event, users);
    return c.body(null, status);
  },
);

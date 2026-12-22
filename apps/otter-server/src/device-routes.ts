import * as G from "effect/SchemaGetter";
import * as Effect from "effect/Effect";
import { Hono } from "hono";
import type { App } from "./env.ts";

import * as S from "effect/Schema";
import * as push from "./push.ts";
import * as notificationConnections from "./notification-connections.ts";
import * as apns from "./apns.ts";
import { input, respond, Refused, mailbox } from "./route-input.ts";
export const deviceRoutes = new Hono<App>();

deviceRoutes.put(
  "/push/device",
  input(
    "json",
    S.Struct({
      token: S.String.check(S.isPattern(/^(?:[a-fA-F0-9]{2}){1,256}$/)).pipe(
        S.decode({ decode: G.transform((value) => value.toLowerCase()), encode: G.passthrough() }),
      ),
      topic: S.String.check(S.isMinLength(1), S.isMaxLength(255)),
      environment: S.Literals(["sandbox", "production"]),
      mode: S.Literals(["off", "inbox", "all"]),
      mailboxes: S.mutable(S.Array(mailbox)).check(S.isMaxLength(32)),
    }),
    { strict: true },
  ),
  (c) =>
    respond(
      c,
      Effect.gen(function* () {
        if (!apns.configured(c.env))
          return yield* new Refused({ status: 503, message: "iPhone push is not configured." });
        yield* push.register(c.env, c.var.session, c.req.valid("json"));
        for (const email of c.req.valid("json").mailboxes) {
          if (yield* notificationConnections.connection(c.var.session.user.id, email)) {
            yield* notificationConnections.nudge(c.env, c.var.session.user.id, email);
          }
        }
        return c.body(null, 204);
      }),
    ),
);

deviceRoutes.delete("/push/device", (c) =>
  respond(
    c,
    Effect.gen(function* () {
      yield* push.remove(c.var.session.user.id, c.var.session.id);
      return c.body(null, 204);
    }),
  ),
);

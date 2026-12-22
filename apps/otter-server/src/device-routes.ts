import * as Effect from "effect/Effect";
import { Hono } from "hono";
import type { App } from "./env.ts";
import { zValidator } from "@hono/zod-validator";

import { z } from "zod";
import * as push from "./push.ts";
import * as notificationConnections from "./notification-connections.ts";
import * as apns from "./apns.ts";
import { respond, Refused, mailbox, rejectInvalid } from "./route-input.ts";
export const deviceRoutes = new Hono<App>();

deviceRoutes.put(
  "/push/device",
  zValidator(
    "json",
    z
      .object({
        token: z
          .string()
          .regex(/^(?:[a-fA-F0-9]{2}){1,256}$/)
          .transform((value) => value.toLowerCase()),
        topic: z.string().min(1).max(255),
        environment: z.enum(["sandbox", "production"]),
        mode: z.enum(["off", "inbox", "all"]),
        mailboxes: z.array(mailbox).max(32),
      })
      .strict(),
    rejectInvalid,
  ),
  (c) =>
    respond(
      Effect.gen(function* () {
        if (!apns.configured(c.env))
          return yield* new Refused({ status: 503, message: "iPhone push is not configured." });
        yield* push.register(c.env, c.var.session, c.req.valid("json"));
        for (const email of c.req.valid("json").mailboxes) {
          if (yield* notificationConnections.connection(c.env, c.var.session.user.id, email)) {
            yield* notificationConnections.nudge(c.env, c.var.session.user.id, email);
          }
        }
        return c.body(null, 204);
      }),
    ),
);

deviceRoutes.delete("/push/device", (c) =>
  respond(
    Effect.gen(function* () {
      yield* push.remove(c.env, c.var.session.user.id, c.var.session.id);
      return c.body(null, 204);
    }),
  ),
);

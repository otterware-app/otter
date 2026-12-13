import { Hono } from "hono";
import type { App } from "./env.ts";
import { zValidator } from "@hono/zod-validator";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import * as push from "./push.ts";
import * as notificationConnections from "./notification-connections.ts";
import * as apns from "./apns.ts";
import { mailbox, rejectInvalid } from "./route-input.ts";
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
  async (c) => {
    if (!apns.configured(c.env))
      throw new HTTPException(503, { message: "iPhone push is not configured." });
    await push.register(c.env, c.var.session, c.req.valid("json"));
    for (const email of c.req.valid("json").mailboxes) {
      if (await notificationConnections.connection(c.env, c.var.session.user.id, email)) {
        await notificationConnections.nudge(c.env, c.var.session.user.id, email);
      }
    }
    return c.body(null, 204);
  },
);

deviceRoutes.delete("/push/device", async (c) => {
  await push.remove(c.env, c.var.session.user.id, c.var.session.id);
  return c.body(null, 204);
});

import { Hono } from "hono";
import type { App } from "./env.ts";
import { zValidator } from "@hono/zod-validator";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import {
  GMAIL_SIGN_IN_CANCELLED,
  type CalendarWatchResponse,
  type OutlookWatchResponse,
} from "@otter/contracts/relay";
import { parseServices } from "@otter/contracts";
import * as gmail from "./gmail.ts";
import * as outlook from "./outlook.ts";
import * as calendarPush from "./calendar-push.ts";
import * as store from "./store.ts";
import { rejectInvalid, demoOnly, mailbox } from "./route-input.ts";
export const providerRoutes = new Hono<App>();

providerRoutes.get("/gmail/authorize", (c) =>
  gmail
    .authorizeUrl(
      c.env,
      c.var.session.user.id,
      c.req.query("login_hint"),
      parseServices(c.req.query("services")),
    )
    .then((url) => c.redirect(url)),
);

providerRoutes.get("/gmail/callback", async (c) => {
  const { code, state, error } = c.req.query();
  try {
    if (error === "access_denied")
      return gmail.popupResponse(c.env, { error: GMAIL_SIGN_IN_CANCELLED });
    if (error || !code || !state) throw new Error(error ?? "missing code");
    if ((await gmail.stateUser(c.env, state)) !== c.var.session.user.id) {
      throw new Error("signed in as someone else");
    }
    return gmail.popupResponse(c.env, {
      result: await gmail.completeSignIn(c.env, c.var.session.user.id, code),
    });
  } catch (err) {
    console.warn("Gmail sign-in failed", String(err));
    return gmail.popupResponse(c.env, { error: String(err) });
  }
});

providerRoutes.post(
  "/gmail/token",
  zValidator("json", z.object({ sealed: z.string() }), rejectInvalid),
  async (c) => {
    try {
      return c.json(await gmail.refresh(c.env, c.var.session.user.id, c.req.valid("json").sealed));
    } catch (err) {
      if (err instanceof gmail.GoogleTokenError && err.revoked) {
        throw new HTTPException(410, { message: "Google revoked this sign-in." });
      }
      if (err instanceof gmail.GoogleTokenError)
        throw new HTTPException(502, { message: err.message });
      throw new HTTPException(400, { message: "Invalid sealed token." });
    }
  },
);

providerRoutes.post(
  "/dev/gmail",
  demoOnly,
  zValidator("json", z.object({ refreshToken: z.string().min(1) }), rejectInvalid),
  async (c) =>
    c.json(await gmail.demoSignIn(c.env, c.var.session.user.id, c.req.valid("json").refreshToken)),
);

providerRoutes.post(
  "/dev/outlook",
  demoOnly,
  zValidator("json", z.object({ refreshToken: z.string().min(1) }), rejectInvalid),
  async (c) =>
    c.json(
      await outlook.demoSignIn(c.env, c.var.session.user.id, c.req.valid("json").refreshToken),
    ),
);

providerRoutes.get("/outlook/authorize", async (c) => {
  if (!outlook.configured(c.env))
    throw new HTTPException(503, { message: "Outlook sign-in is not configured." });
  return c.redirect(
    await outlook.authorizeUrl(
      c.env,
      c.var.session.user.id,
      c.req.query("login_hint"),
      parseServices(c.req.query("services")),
      outlook.parseSharedMail(c.req.query("sharedMail")),
    ),
  );
});

providerRoutes.get("/outlook/callback", async (c) => {
  const { code, state, error } = c.req.query();
  try {
    if (error === "access_denied")
      return outlook.popupResponse(c.env, { error: GMAIL_SIGN_IN_CANCELLED });
    if (error || !code || !state) throw new Error(error ?? "missing code");
    const { userId, services, sharedMail } = await outlook.readState(c.env, state);
    if (userId !== c.var.session.user.id) throw new Error("signed in as someone else");
    return outlook.popupResponse(c.env, {
      result: await outlook.completeSignIn(c.env, userId, code, services, sharedMail),
    });
  } catch (err) {
    console.warn("Outlook sign-in failed", String(err));
    return outlook.popupResponse(c.env, { error: String(err) });
  }
});

providerRoutes.post(
  "/outlook/token",
  zValidator("json", z.object({ sealed: z.string() }), rejectInvalid),
  async (c) => {
    try {
      return c.json(
        await outlook.refresh(c.env, c.var.session.user.id, c.req.valid("json").sealed),
      );
    } catch (err) {
      if (err instanceof outlook.MicrosoftTokenError && err.revoked) {
        throw new HTTPException(410, { message: "Microsoft revoked this sign-in." });
      }
      if (err instanceof outlook.MicrosoftTokenError)
        throw new HTTPException(502, { message: err.message });
      throw new HTTPException(400, { message: "Invalid sealed token." });
    }
  },
);

providerRoutes.post(
  "/outlook/watch",
  zValidator("json", z.object({ email: mailbox }), rejectInvalid),
  async (c) => {
    const { email } = c.req.valid("json");
    if ((await store.linkedProvider(c.var.db, c.var.session.user.id, email)) !== "outlook") {
      throw new HTTPException(404, { message: "No such Outlook mailbox." });
    }
    return c.json({
      notificationUrl: outlook.notificationUrl(c.env, email),
      clientState: await outlook.clientState(c.env, email),
    } satisfies OutlookWatchResponse);
  },
);

providerRoutes.post(
  "/calendar/watch",
  zValidator("json", z.object({ email: mailbox }), rejectInvalid),
  async (c) => {
    const { email } = c.req.valid("json");
    const provider = await store.linkedProvider(c.var.db, c.var.session.user.id, email);
    if (provider !== "gmail" && provider !== "outlook") {
      throw new HTTPException(404, { message: "No such Gmail or Outlook mailbox." });
    }
    return c.json({
      notificationUrl: calendarPush.notificationUrl(c.env, email),
      token: await calendarPush.calendarToken(c.env, provider, email),
    } satisfies CalendarWatchResponse);
  },
);

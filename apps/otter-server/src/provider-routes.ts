import * as Effect from "effect/Effect";
import { Hono } from "hono";
import type { App } from "./env.ts";

import * as S from "effect/Schema";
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
import { input, respond, Refused, demoOnly, mailbox } from "./route-input.ts";
export const providerRoutes = new Hono<App>();

providerRoutes.get("/gmail/authorize", (c) =>
  respond(
    c,
    gmail
      .authorizeUrl(
        c.env,
        c.var.session.user.id,
        c.req.query("login_hint"),
        parseServices(c.req.query("services")),
      )
      .pipe(Effect.map((url) => c.redirect(url))),
  ),
);
providerRoutes.get("/gmail/callback", (c) =>
  respond(
    c,
    Effect.gen(function* () {
      const { code, state, error } = c.req.query();
      return yield* Effect.gen(function* () {
        if (error === "access_denied")
          return gmail.popupResponse(c.env, { error: GMAIL_SIGN_IN_CANCELLED });
        if (error || !code || !state) return yield* Effect.fail(new Error(error ?? "missing code"));
        if ((yield* gmail.stateUser(c.env, state)) !== c.var.session.user.id) {
          return yield* Effect.fail(new Error("signed in as someone else"));
        }
        return gmail.popupResponse(c.env, {
          result: yield* gmail.completeSignIn(c.env, c.var.session.user.id, code),
        });
      }).pipe(
        Effect.catch((err) =>
          Effect.sync(() => {
            console.warn("Gmail sign-in failed", String(err));
            return gmail.popupResponse(c.env, { error: String(err) });
          }),
        ),
      );
    }),
  ),
);

function refreshFailure(
  error: gmail.GoogleTokenError | outlook.MicrosoftTokenError,
  provider: string,
) {
  return error.revoked
    ? new Refused({ status: 410, message: `${provider} revoked this sign-in.` })
    : new Refused({ status: 502, message: error.message });
}

providerRoutes.post("/gmail/token", input("json", S.Struct({ sealed: S.String })), (c) =>
  respond(
    c,
    Effect.gen(function* () {
      const result = yield* gmail
        .refresh(c.env, c.var.session.user.id, c.req.valid("json").sealed)
        .pipe(
          Effect.catchTag(
            "GoogleTokenError",
            (error) => Effect.fail(refreshFailure(error, "Google")),
            () => Effect.fail(new Refused({ status: 400, message: "Invalid sealed token." })),
          ),
        );
      return c.json(result);
    }),
  ),
);

providerRoutes.post(
  "/dev/gmail",
  demoOnly,
  input("json", S.Struct({ refreshToken: S.String.check(S.isMinLength(1)) })),
  (c) =>
    respond(
      c,
      Effect.gen(function* () {
        return c.json(
          yield* gmail.demoSignIn(c.env, c.var.session.user.id, c.req.valid("json").refreshToken),
        );
      }),
    ),
);

providerRoutes.post(
  "/dev/outlook",
  demoOnly,
  input("json", S.Struct({ refreshToken: S.String.check(S.isMinLength(1)) })),
  (c) =>
    respond(
      c,
      Effect.gen(function* () {
        return c.json(
          yield* outlook.demoSignIn(c.env, c.var.session.user.id, c.req.valid("json").refreshToken),
        );
      }),
    ),
);

providerRoutes.get("/outlook/authorize", (c) =>
  respond(
    c,
    Effect.gen(function* () {
      if (!outlook.configured(c.env))
        return yield* new Refused({ status: 503, message: "Outlook sign-in is not configured." });
      return c.redirect(
        yield* outlook.authorizeUrl(
          c.env,
          c.var.session.user.id,
          c.req.query("login_hint"),
          parseServices(c.req.query("services")),
          outlook.parseSharedMail(c.req.query("sharedMail")),
        ),
      );
    }),
  ),
);

providerRoutes.get("/outlook/callback", (c) =>
  respond(
    c,
    Effect.gen(function* () {
      const { code, state, error } = c.req.query();
      return yield* Effect.gen(function* () {
        if (error === "access_denied")
          return outlook.popupResponse(c.env, { error: GMAIL_SIGN_IN_CANCELLED });
        if (error || !code || !state) return yield* Effect.fail(new Error(error ?? "missing code"));
        const { userId, services, sharedMail } = yield* outlook.readState(c.env, state);
        if (userId !== c.var.session.user.id)
          return yield* Effect.fail(new Error("signed in as someone else"));
        return outlook.popupResponse(c.env, {
          result: yield* outlook.completeSignIn(c.env, userId, code, services, sharedMail),
        });
      }).pipe(
        Effect.catch((err) =>
          Effect.sync(() => {
            console.warn("Outlook sign-in failed", String(err));
            return outlook.popupResponse(c.env, { error: String(err) });
          }),
        ),
      );
    }),
  ),
);

providerRoutes.post("/outlook/token", input("json", S.Struct({ sealed: S.String })), (c) =>
  respond(
    c,
    Effect.gen(function* () {
      const result = yield* outlook
        .refresh(c.env, c.var.session.user.id, c.req.valid("json").sealed)
        .pipe(
          Effect.catchTag(
            "MicrosoftTokenError",
            (error) => Effect.fail(refreshFailure(error, "Microsoft")),
            () => Effect.fail(new Refused({ status: 400, message: "Invalid sealed token." })),
          ),
        );
      return c.json(result);
    }),
  ),
);

providerRoutes.post("/outlook/watch", input("json", S.Struct({ email: mailbox })), (c) =>
  respond(
    c,
    Effect.gen(function* () {
      const { email } = c.req.valid("json");
      if ((yield* store.linkedProvider(c.var.session.user.id, email)) !== "outlook") {
        return yield* new Refused({ status: 404, message: "No such Outlook mailbox." });
      }
      return c.json({
        notificationUrl: outlook.notificationUrl(c.env, email),
        clientState: yield* outlook.clientState(c.env, email),
      } satisfies OutlookWatchResponse);
    }),
  ),
);

providerRoutes.post("/calendar/watch", input("json", S.Struct({ email: mailbox })), (c) =>
  respond(
    c,
    Effect.gen(function* () {
      const { email } = c.req.valid("json");
      const provider = yield* store.linkedProvider(c.var.session.user.id, email);
      if (provider !== "gmail" && provider !== "outlook") {
        return yield* new Refused({ status: 404, message: "No such Gmail or Outlook mailbox." });
      }
      return c.json({
        notificationUrl: calendarPush.notificationUrl(c.env, email),
        token: yield* calendarPush.calendarToken(c.env, provider, email),
      } satisfies CalendarWatchResponse);
    }),
  ),
);

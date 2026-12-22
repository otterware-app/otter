import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";

import { z } from "zod";
import {
  isAliasPictures,
  isMailboxPicture,
  type ListAccountsResponse,
} from "@otter/contracts/relay";
import type { MailProviderKind } from "@otter/contracts/mail";
import { googleClientIds, googleKeys } from "./auth.ts";
import { InvalidTokenError, remoteKeys, verifyGoogleJwt } from "@otter/shared/google-jwt";
import { MICROSOFT_JWKS_URL, provesMailbox, verifyMicrosoftJwt } from "./microsoft-jwt.ts";
import * as store from "./store.ts";
import * as notificationConnections from "./notification-connections.ts";
import { type Env, type App } from "./env.ts";
import { respond, Refused, rejectInvalid, mailbox, mailServer, hub } from "./route-input.ts";
export const mailboxRoutes = new Hono<App>();

const tokenFailure = (err: Error) =>
  err instanceof InvalidTokenError
    ? new Refused({ status: 401, message: `Invalid ID token (${err.message}).` })
    : err;
const verifyIdToken = (env: Env, idToken: string) =>
  attempt(() => verifyGoogleJwt(idToken, googleClientIds(env), googleKeys(env))).pipe(
    Effect.mapError(tokenFailure),
  );
const provesOutlook = (env: Env, idToken: string, email: string) => {
  const audiences = [
    env.MICROSOFT_CLIENT_ID,
    ...(env.MICROSOFT_DESKTOP_CLIENT_IDS ?? "").split(","),
  ].filter((id): id is string => Boolean(id));
  return verifyMicrosoftJwt(
    idToken,
    audiences,
    remoteKeys(env.MICROSOFT_JWKS_URL || MICROSOFT_JWKS_URL),
  ).pipe(
    Effect.mapError(tokenFailure),
    Effect.map((claims) => provesMailbox(claims, email)),
  );
};
const profileField = z.string().max(2048).nullable().optional();

/**
 * `?providers=gmail,imap,outlook`: the providers the client knows. Builds
 * from before IMAP don't send it, and would take any mailbox for a Gmail
 * account.
 */
const providersQuery = z.object({
  providers: z
    .string()
    .optional()
    .transform((list) =>
      (list ?? "gmail")
        .split(",")
        .filter((p): p is MailProviderKind => p === "gmail" || p === "imap" || p === "outlook"),
    ),
});

mailboxRoutes.get("/accounts", zValidator("query", providersQuery, rejectInvalid), (c) =>
  respond(
    Effect.gen(function* () {
      const { providers } = c.req.valid("query");
      const accounts = yield* store.listAccounts(c.var.db, c.var.session.user.id, providers);
      return c.json({ accounts } satisfies ListAccountsResponse);
    }),
  ),
);

/**
 * Link a mailbox. Linking a Gmail or Outlook account needs an ID token (Google's, Microsoft's)
 * for that address: the caller signed in to it. Linking an IMAP one needs its settings, which a
 * later request can change; none can change the provider. What devices know of a mailbox (its
 * name, color, pictures…) is its record in the account's store, not here.
 */
mailboxRoutes.put(
  "/accounts/:email",
  zValidator("param", z.object({ email: mailbox }), rejectInvalid),
  zValidator(
    "json",
    z.object({
      idToken: z.string().optional(),
      provider: z.enum(["gmail", "imap", "outlook"]).optional(),
      imap: z
        .object({ username: z.string().min(1).max(320), imap: mailServer, smtp: mailServer })
        .optional(),
      // Only builds from before mailbox records send these: `GET` answers them back to them.
      name: profileField,
      picture: profileField,
      displayName: profileField,
      color: profileField,
      customPicture: z.string().refine(isMailboxPicture).nullable().optional(),
      aliasPictures: z.record(z.string(), z.string()).refine(isAliasPictures).nullable().optional(),
    }),
    rejectInvalid,
  ),
  (c) =>
    respond(
      Effect.gen(function* () {
        const { email } = c.req.valid("param");
        const { idToken, ...patch } = c.req.valid("json");
        const { db, session } = c.var;
        const linked = yield* store.linkedProvider(db, session.user.id, email);
        const provider = patch.provider ?? linked ?? "gmail";
        if (linked && linked !== provider) {
          return yield* new Refused({
            status: 409,
            message: `Linked as ${linked}: unlink it first.`,
          });
        }
        if (provider !== "imap" && patch.imap) {
          return yield* new Refused({
            status: 400,
            message: "IMAP settings are for IMAP mailboxes.",
          });
        }
        if (!linked && provider === "imap" && !patch.imap) {
          return yield* new Refused({
            status: 400,
            message: "Linking an IMAP mailbox needs its settings.",
          });
        }
        if (!linked && provider === "gmail") {
          if (!idToken)
            return yield* new Refused({ status: 403, message: "Linking needs an ID token." });
          if ((yield* verifyIdToken(c.env, idToken)).email !== email) {
            return yield* new Refused({
              status: 403,
              message: "The ID token is for another address.",
            });
          }
        }
        if (!linked && provider === "outlook") {
          if (!idToken)
            return yield* new Refused({ status: 403, message: "Linking needs an ID token." });
          if (!(yield* provesOutlook(c.env, idToken, email))) {
            return yield* new Refused({
              status: 403,
              message: "The ID token doesn't prove this address.",
            });
          }
        }
        yield* store.putAccount(db, session.user.id, email, patch);
        yield* attempt(() => hub(c.env, session.user.id).publish({ type: "accounts" }));
        return c.body(null, 204);
      }),
    ),
);

mailboxRoutes.delete(
  "/accounts/:email",
  zValidator("param", z.object({ email: mailbox }), rejectInvalid),
  zValidator("query", providersQuery, rejectInvalid),
  (c) =>
    respond(
      Effect.gen(function* () {
        const userId = c.var.session.user.id;
        const { email } = c.req.valid("param");
        if (yield* store.deleteAccount(c.var.db, userId, email, c.req.valid("query").providers)) {
          yield* notificationConnections.remove(c.env, userId, email);
          yield* attempt(() => hub(c.env, userId).forgetPush(email));
          yield* attempt(() => hub(c.env, userId).publish({ type: "accounts" }));
        }
        return c.body(null, 204);
      }),
    ),
);

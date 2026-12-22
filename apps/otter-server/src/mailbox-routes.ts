import * as G from "effect/SchemaGetter";
import { recordKey } from "@otter/contracts/formats";
import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { Hono } from "hono";

import * as S from "effect/Schema";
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
import { input, respond, Refused, mailbox, linkedSettings, hub } from "./route-input.ts";
export const mailboxRoutes = new Hono<App>();

const tokenFailure = (err: InvalidTokenError) =>
  Effect.fail(new Refused({ status: 401, message: `Invalid ID token (${err.message}).` }));
const verifyIdToken = (env: Env, idToken: string) =>
  verifyGoogleJwt(idToken, googleClientIds(env), googleKeys(env)).pipe(
    Effect.catchTag("InvalidTokenError", tokenFailure),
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
    Effect.catchTag("InvalidTokenError", tokenFailure),
    Effect.map((claims) => provesMailbox(claims, email)),
  );
};
const profileField = S.optional(S.NullOr(S.String.check(S.isMaxLength(2048))));

/**
 * `?providers=gmail,imap,outlook`: the providers the client knows. Builds
 * from before IMAP don't send it, and would take any mailbox for a Gmail
 * account.
 */
const providersQuery = S.Struct({
  providers: S.String.pipe(
    S.withDecodingDefault(Effect.succeed("gmail")),
    S.decodeTo(S.mutable(S.Array(S.Literals(["gmail", "imap", "outlook"]))), {
      decode: G.transform((list) =>
        list
          .split(",")
          .filter((p): p is MailProviderKind => p === "gmail" || p === "imap" || p === "outlook"),
      ),
      encode: G.transform((providers) => providers.join(",")),
    }),
  ),
});

mailboxRoutes.get("/accounts", input("query", providersQuery), (c) =>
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
  input("param", S.Struct({ email: mailbox })),
  input(
    "json",
    S.Struct({
      idToken: S.optional(S.String),
      provider: S.optional(S.Literals(["gmail", "imap", "outlook"])),
      imap: S.optional(linkedSettings),
      // Only builds from before mailbox records send these: `GET` answers them back to them.
      name: profileField,
      picture: profileField,
      displayName: profileField,
      color: profileField,
      customPicture: S.optional(S.NullOr(S.String.check(S.makeFilter(isMailboxPicture)))),
      aliasPictures: S.optional(
        S.NullOr(S.Record(recordKey, S.String).check(S.makeFilter(isAliasPictures))),
      ),
    }),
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
  input("param", S.Struct({ email: mailbox })),
  input("query", providersQuery),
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

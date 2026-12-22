import * as Struct from "effect/Struct";
import { recordKey } from "@otter/contracts/formats";
import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { Hono } from "hono";
import type { App } from "./env.ts";

import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import * as S from "effect/Schema";
import { isAliasPictures, isMailboxPicture } from "@otter/contracts/relay";
import {
  AGENT_SYNC_BATCH,
  AGENT_SYNC_TURNS,
  type AgentMutation,
  type AgentSyncResponse,
} from "@otter/contracts/agent-sync";
import { input, respond, linkedSettings, mailbox, hub } from "./route-input.ts";
export const syncRoutes = new Hono<App>();

const id = S.String.check(S.isPattern(/^[a-zA-Z0-9_-]{1,64}$/));

const timestamp = S.Natural;

const settings = S.Record(recordKey, S.Unknown).check(
  S.makeFilter((value) => Object.keys(value).every((key) => key.length <= 64)),
);

// These records are written back by devices with different versions of the app.
const extras = [S.Record(recordKey, S.Unknown)] as const;
const stored = <const Fields extends S.Struct.Fields>(fields: Fields) =>
  S.StructWithRest(S.Struct(fields), extras);

const tabRef = S.Union([
  stored({
    kind: S.Literals(["thread", "draft"]),
    accountId: S.String.check(S.isMaxLength(320)),
    id: S.String.check(S.isMaxLength(512)),
  }),
  stored({ kind: S.Literal("page"), url: S.String.check(S.isMaxLength(8192)) }),
  stored({ kind: S.Literal("file"), href: S.String.check(S.isMaxLength(8192)) }),
]);

const chatRecord = stored({
  id,
  title: S.optional(S.String.check(S.isMaxLength(2000))),
  provider: S.optional(S.String.check(S.isPattern(/^[a-z0-9-]{1,40}$/))),
  sessionId: S.optional(S.NullOr(S.String.check(S.isMaxLength(256)))),
  sessionOwned: S.optional(S.Boolean),
  lastResponseId: S.optional(S.NullOr(S.String.check(S.isMaxLength(256)))),
  device: S.optional(
    S.NullOr(
      stored({ id: S.String.check(S.isMaxLength(64)), name: S.String.check(S.isMaxLength(200)) }),
    ),
  ),
  createdAt: S.optional(timestamp),
  updatedAt: S.optional(timestamp),
  snoozedUntil: S.optional(S.NullOr(timestamp)),
  settledAt: S.optional(S.NullOr(timestamp)),
  pinnedAt: S.optional(S.NullOr(timestamp)),
  returnedAt: S.optional(S.NullOr(timestamp)),
  cursor: S.optional(S.NullOr(S.String.check(S.isMaxLength(256)))),
  tabs: S.optional(
    S.Array(
      stored({
        id: S.String.check(S.isMaxLength(8300)),
        title: S.String.check(S.isMaxLength(2000)),
        ref: tabRef,
        addedAt: timestamp,
        made: S.optional(S.Boolean),
        closedAt: S.optional(S.NullOr(timestamp)),
      }),
    ).check(S.isMaxLength(500)),
  ),
});

const turn = stored({
  id: S.String.check(S.isMaxLength(200)),
  role: S.Literals(["user", "assistant"]),
  text: S.String,
});
const mailboxFields = {
  provider: S.Literals(["gmail", "imap", "outlook"]),
  imap: linkedSettings,
  services: S.Array(S.Literals(["mail", "calendar"])).check(S.isMaxLength(2)),
  name: S.String.check(S.isMaxLength(2048)),
  picture: S.String.check(S.isMaxLength(2048)),
  displayName: S.String.check(S.isMaxLength(2048)),
  color: S.String.check(S.isMaxLength(64)),
  customPicture: S.String.check(S.makeFilter(isMailboxPicture)),
  aliasPictures: S.Record(recordKey, S.String).check(S.makeFilter(isAliasPictures)),
  signature: S.String.check(S.isMaxLength(100_000)),
  sendAs: S.Array(S.String.check(S.isMaxLength(320))).check(S.isMaxLength(100)),
  aliasMailboxes: S.Array(
    stored({
      address: S.String.check(S.isMaxLength(320)),
      name: S.optional(S.String.check(S.isMaxLength(200))),
      color: S.optional(S.String.check(S.isMaxLength(64))),
      signature: S.optional(S.String.check(S.isMaxLength(100_000))),
    }),
  ).check(S.isMaxLength(100)),
};

const optional = Struct.map(mailboxFields, S.optional);
const removable = S.Struct(Struct.omit(mailboxFields, ["provider"]))
  .mapFields(Struct.map(S.NullOr))
  .mapFields(Struct.map(S.optional));
const mutation = S.Union([
  S.Struct({
    op: S.Literal("agent.set"),
    id,
    kind: S.String.check(S.isPattern(/^[a-z0-9-]{1,40}$/)),
    name: S.optional(S.String.check(S.isMinLength(1), S.isMaxLength(60))),
    avatar: S.optional(
      S.NullOr(S.String.check(S.makeFilter((v) => v === "" || isMailboxPicture(v)))),
    ),
    settings: S.optional(settings),
    addedAt: S.optional(timestamp),
  }),
  S.Struct({ op: S.Literal("agent.device"), id, device: id, settings }),
  S.Struct({ op: S.Literal("agent.remove"), id }),
  S.Struct({
    op: S.Literal("secret.set"),
    agent: id,
    name: S.String.check(S.isPattern(/^[a-z0-9-]{1,40}$/)),
    value: S.NullOr(S.String.check(S.isMinLength(1)).check(S.isMaxLength(16_384))),
  }),
  S.Struct({ op: S.Literal("select"), id: S.NullOr(id) }),
  S.Struct({ op: S.Literal("chat.set"), chat: chatRecord, ifNewer: S.optional(S.Literal(true)) }),
  S.Struct({
    op: S.Literal("chat.delete"),
    id,
    into: S.optional(
      S.Struct({
        chat: id,
        known: S.Array(S.String.check(S.isMaxLength(200))).check(S.isMaxLength(20_000)),
      }),
    ),
  }),
  S.Struct({
    op: S.Literal("turns"),
    chat: id,
    put: S.Array(turn).check(S.isMaxLength(AGENT_SYNC_TURNS)),
    order: S.Array(S.String.check(S.isMaxLength(200))).check(S.isMaxLength(20_000)),
    removed: S.optional(S.Array(S.String.check(S.isMaxLength(200))).check(S.isMaxLength(20_000))),
    imported: S.optional(S.Literal(true)),
  }),
  S.Struct({
    op: S.Literal("pref.set"),
    name: S.String.check(S.isPattern(/^[a-zA-Z0-9:._-]{1,100}$/)),
    value: S.Unknown,
    missing: S.optional(S.Literal(true)),
  }),
  S.Struct({
    op: S.Literal("mailbox.add"),
    mailbox: stored({
      ...optional,
      provider: mailboxFields.provider,
      email: mailbox,
      addedAt: timestamp,
    }),
  }),
  S.Struct({
    op: S.Literal("mailbox.set"),
    email: mailbox,
    fields: S.StructWithRest(removable, [
      S.Record(
        recordKey.check(
          S.makeFilter((key) => key !== "provider" && key !== "email" && key !== "addedAt"),
        ),
        S.Unknown,
      ),
    ]),
    missing: S.optional(S.Literal(true)),
  }),
  S.Struct({ op: S.Literal("mailbox.remove"), email: mailbox }),
]);

syncRoutes.post(
  "/agent-sync",
  bodyLimit({
    maxSize: AGENT_SYNC_BATCH.bytes + 512 * 1024,
    onError: () => {
      throw new HTTPException(413, { message: "Too much at once." });
    },
  }),
  input(
    "json",
    S.Struct({
      client: id,
      since: S.Natural,
      mutations: S.Array(S.Struct({ id: S.Int.check(S.isGreaterThan(0)), mutation })).check(
        S.isMaxLength(AGENT_SYNC_BATCH.mutations),
      ),
    }),
  ),
  (c) =>
    respond(
      c,
      Effect.gen(function* () {
        const { id: sessionId, user } = c.var.session;
        const userId = user.id;
        const request = c.req.valid("json");
        return c.json(
          yield* attempt<AgentSyncResponse>(() =>
            hub(c.env, userId).agentSync(userId, sessionId, {
              ...request,
              mutations: request.mutations as { id: number; mutation: AgentMutation }[],
            }),
          ),
        );
      }),
    ),
);

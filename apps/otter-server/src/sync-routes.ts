import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { Hono } from "hono";
import type { App } from "./env.ts";
import { zValidator } from "@hono/zod-validator";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { isAliasPictures, isMailboxPicture } from "@otter/contracts/relay";
import {
  AGENT_SYNC_BATCH,
  AGENT_SYNC_TURNS,
  type AgentMutation,
  type AgentSyncResponse,
} from "@otter/contracts/agent-sync";
import { respond, mailServer, mailbox, rejectInvalid, hub } from "./route-input.ts";
export const syncRoutes = new Hono<App>();

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);

const timestamp = z.number().int().nonnegative();

const settings = z.record(z.string().max(64), z.unknown());

const tabRef = z.discriminatedUnion("kind", [
  z.object({
    kind: z.enum(["thread", "draft"]),
    accountId: z.string().max(320),
    id: z.string().max(512),
  }),
  z.object({ kind: z.literal("page"), url: z.string().max(8192) }),
  z.object({ kind: z.literal("file"), href: z.string().max(8192) }),
]);

const chatRecord = z.object({
  id,
  title: z.string().max(2000).optional(),
  provider: z
    .string()
    .regex(/^[a-z0-9-]{1,40}$/)
    .optional(),
  sessionId: z.string().max(256).nullable().optional(),
  sessionOwned: z.boolean().optional(),
  lastResponseId: z.string().max(256).nullable().optional(),
  device: z
    .object({ id: z.string().max(64), name: z.string().max(200) })
    .nullable()
    .optional(),
  createdAt: timestamp.optional(),
  updatedAt: timestamp.optional(),
  snoozedUntil: timestamp.nullish(),
  settledAt: timestamp.nullish(),
  pinnedAt: timestamp.nullish(),
  returnedAt: timestamp.nullish(),
  cursor: z.string().max(256).nullish(),
  tabs: z
    .array(
      z.object({
        id: z.string().max(8300),
        title: z.string().max(2000),
        ref: tabRef,
        addedAt: timestamp,
        made: z.boolean().optional(),
        closedAt: timestamp.nullish(),
      }),
    )
    .max(500)
    .optional(),
});

const turn = z.looseObject({
  id: z.string().max(200),
  role: z.enum(["user", "assistant"]),
  text: z.string(),
});

const mailboxFields = {
  provider: z.enum(["gmail", "imap", "outlook"]),
  imap: z.object({ username: z.string().min(1).max(320), imap: mailServer, smtp: mailServer }),
  services: z.array(z.enum(["mail", "calendar"])).max(2),
  name: z.string().max(2048),
  picture: z.string().max(2048),
  displayName: z.string().max(2048),
  color: z.string().max(64),
  customPicture: z.string().refine(isMailboxPicture),
  aliasPictures: z.record(z.string(), z.string()).refine(isAliasPictures),
  signature: z.string().max(100_000),
  sendAs: z.array(z.string().max(320)).max(100),
  aliasMailboxes: z
    .array(
      z.object({
        address: z.string().max(320),
        name: z.string().max(200).optional(),
        color: z.string().max(64).optional(),
        signature: z.string().max(100_000).optional(),
      }),
    )
    .max(100),
};

const optional = <T extends Record<string, z.ZodType>>(fields: T) =>
  Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.optional()])) as {
    [K in keyof T]: z.ZodOptional<T[K]>;
  };

const removable = <T extends Record<string, z.ZodType>>(fields: T) =>
  Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.nullable().optional()])) as {
    [K in keyof T]: z.ZodOptional<z.ZodNullable<T[K]>>;
  };

const mutation = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("agent.set"),
    id,
    kind: z.string().regex(/^[a-z0-9-]{1,40}$/),
    name: z.string().min(1).max(60).optional(),
    avatar: z
      .string()
      .refine((v) => v === "" || isMailboxPicture(v))
      .nullable()
      .optional(),
    settings: settings.optional(),
    addedAt: timestamp.optional(),
  }),
  z.object({ op: z.literal("agent.device"), id, device: id, settings }),
  z.object({ op: z.literal("agent.remove"), id }),
  z.object({
    op: z.literal("secret.set"),
    agent: id,
    name: z.string().regex(/^[a-z0-9-]{1,40}$/),
    value: z.string().min(1).max(16_384).nullable(),
  }),
  z.object({ op: z.literal("select"), id: id.nullable() }),
  z.object({ op: z.literal("chat.set"), chat: chatRecord, ifNewer: z.literal(true).optional() }),
  z.object({
    op: z.literal("chat.delete"),
    id,
    into: z.object({ chat: id, known: z.array(z.string().max(200)).max(20_000) }).optional(),
  }),
  z.object({
    op: z.literal("turns"),
    chat: id,
    put: z.array(turn).max(AGENT_SYNC_TURNS),
    order: z.array(z.string().max(200)).max(20_000),
    removed: z.array(z.string().max(200)).max(20_000).optional(),
    imported: z.literal(true).optional(),
  }),
  z.object({
    op: z.literal("pref.set"),
    name: z.string().regex(/^[a-zA-Z0-9:._-]{1,100}$/),
    value: z.unknown(),
    missing: z.literal(true).optional(),
  }),
  z.object({
    op: z.literal("mailbox.add"),
    mailbox: z.object({
      ...optional(mailboxFields),
      provider: mailboxFields.provider,
      email: mailbox,
      addedAt: timestamp,
    }),
  }),
  z.object({
    op: z.literal("mailbox.set"),
    email: mailbox,
    fields: z.object(removable(mailboxFields)).omit({ provider: true }),
    missing: z.literal(true).optional(),
  }),
  z.object({ op: z.literal("mailbox.remove"), email: mailbox }),
]);

syncRoutes.post(
  "/agent-sync",
  bodyLimit({
    maxSize: AGENT_SYNC_BATCH.bytes + 512 * 1024,
    onError: () => {
      throw new HTTPException(413, { message: "Too much at once." });
    },
  }),
  zValidator(
    "json",
    z.object({
      client: id,
      since: z.number().int().nonnegative(),
      mutations: z
        .array(z.object({ id: z.number().int().positive(), mutation }))
        .max(AGENT_SYNC_BATCH.mutations),
    }),
    rejectInvalid,
  ),
  (c) =>
    respond(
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

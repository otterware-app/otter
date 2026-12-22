import { readableItems } from "@otter/shared/schema";
import * as G from "effect/SchemaGetter";
import { input, respond, Refused } from "./route-input.ts";
import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
/**
 * Agent channels: an agent's gateway (an OpenClaw or Hermes plugin) tells the
 * account's devices it has delivered something for the user. It sends a
 * pointer, with the chat's title and the agent's name for an iPhone's alert, never the text;
 * the devices read that from the gateway themselves. The relay passes pointers on and keeps none.
 */

import { D1Client } from "@effect/sql-d1/D1Client";

import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import * as S from "effect/Schema";
import { agentTokenHash, newAgentToken } from "@otter/contracts/agent-tokens";
import type { AgentChannel, AgentPointer } from "@otter/contracts/relay";

import type { App } from "./env.ts";

const readChannels = S.decodeUnknownEffect(
  readableItems(
    S.Struct({
      id: S.String,
      label: S.String,
      createdAt: S.Number,
      lastUsedAt: S.NullOr(S.Number),
    }),
  ),
);
const readCount = S.decodeUnknownEffect(S.Tuple([S.Struct({ n: S.Number })]));
const readTarget = S.decodeUnknownEffect(
  S.Array(S.Struct({ id: S.String, userId: S.String, lastUsedAt: S.NullOr(S.Number) })),
);

export const CHANNEL_TOKEN_PREFIX = "otter_ch_";
const MAX_CHANNELS = 20;
/** How stale `lastUsedAt` may get before a pointer writes it again. */
const LAST_USED_EVERY_MS = 60 * 60 * 1000;

const id = S.String.check(S.isMaxLength(200));
/** Words for an alert, cut to fit rather than turned away: a long title shouldn't cost the push. */
const shown = (limit: number) =>
  S.Trim.pipe(
    S.decode({
      decode: G.transform((text) => Array.from(text).slice(0, limit).join("")),
      encode: G.passthrough(),
    }),
  );
const pointer = S.Struct({
  kind: S.Literals(["message", "question", "approval", "finished"]),
  agentId: S.String.check(S.isMinLength(1), S.isMaxLength(100)),
  sessionKey: S.NullOr(S.String.check(S.isMaxLength(300))),
  approvalId: S.optional(id),
  approvalKind: S.optional(S.Literals(["exec", "plugin"])),
  resolved: S.optional(S.Boolean),
  questionId: S.optional(id),
  title: S.optional(shown(200)),
  agentName: S.optional(shown(100)),
  at: S.Natural,
});

const invalid = (): never => {
  throw new HTTPException(400, { message: "Invalid request." });
};
/** The account's channels, behind the session check (worker.ts's `authed`). */
export function routes(): Hono<App> {
  const app = new Hono<App>();
  app.get("/agent-channels", (c) =>
    respond(
      c,
      Effect.gen(function* () {
        const sql = yield* D1Client;
        const rows = yield* readChannels(
          yield* sql`SELECT id,label,created_at AS createdAt,last_used_at AS lastUsedAt FROM agent_channels WHERE user_id=${c.var.session.user.id}`,
        );
        return c.json({
          channels: rows.map((r): AgentChannel => ({
            id: r.id,
            label: r.label,
            createdAt: r.createdAt,
            lastUsedAt: r.lastUsedAt,
          })),
        });
      }),
    ),
  );
  app.post(
    "/agent-channels",
    input("json", S.Struct({ label: S.Trim.check(S.isMinLength(1), S.isMaxLength(100)) }), {
      invalid,
    }),
    (c) =>
      respond(
        c,
        Effect.gen(function* () {
          const userId = c.var.session.user.id;
          const sql = yield* D1Client;
          const [{ n }] = yield* readCount(
            yield* sql`SELECT count(*) AS n FROM agent_channels WHERE user_id=${userId}`,
          );
          if (n >= MAX_CHANNELS)
            return yield* new Refused({ status: 413, message: "Too many agent channels." });
          const { token, hash } = yield* attempt(() => newAgentToken(CHANNEL_TOKEN_PREFIX));
          const channel: AgentChannel = {
            id: crypto.randomUUID(),
            label: c.req.valid("json").label,
            createdAt: Date.now(),
            lastUsedAt: null,
          };
          yield* sql`INSERT INTO agent_channels ${sql.insert({ id: channel.id, user_id: userId, token_hash: hash, label: channel.label, created_at: channel.createdAt })}`;
          return c.json({ channel, token });
        }),
      ),
  );
  app.delete("/agent-channels/:id", (c) =>
    respond(
      c,
      Effect.gen(function* () {
        const sql = yield* D1Client;
        yield* sql`DELETE FROM agent_channels WHERE user_id=${c.var.session.user.id} AND id=${c.req.param("id")}`;
        return c.body(null, 204);
      }),
    ),
  );
  return app;
}

/** Where gateways send pointers, with their channel's token instead of a session. */
export function gatewayRoutes(
  publish: (env: App["Bindings"], userId: string, pointer: AgentPointer) => Promise<unknown>,
  /** Told after the gateway has its answer: a slow push doesn't hold up the agent's delivery. */
  notify: (
    env: App["Bindings"],
    userId: string,
    pointer: AgentPointer,
  ) => Effect.Effect<unknown, Error, D1Client>,
): Hono<App> {
  const app = new Hono<App>();
  app.post(
    "/channel/v1/pointers",
    bodyLimit({
      maxSize: 4096,
      onError: () => {
        throw new HTTPException(413, { message: "Too large." });
      },
    }),
    (c, next) =>
      respond(
        c,
        Effect.gen(function* () {
          const token = c.req.header("authorization")?.match(/^Bearer (\S+)$/)?.[1];
          if (!token?.startsWith(CHANNEL_TOKEN_PREFIX))
            return yield* new Refused({ status: 401, message: "Missing channel token." });
          yield* attempt(() => next());
        }),
      ),
    input("json", pointer, { invalid, strict: true }),
    (c) =>
      respond(
        c,
        Effect.gen(function* () {
          const token = c.req.header("authorization")!.slice("Bearer ".length);
          const hash = yield* attempt(() => agentTokenHash(token));
          const sql = yield* D1Client;
          const [channel] = yield* readTarget(
            yield* sql`SELECT id,user_id AS userId,last_used_at AS lastUsedAt FROM agent_channels WHERE token_hash=${hash}`,
          );
          if (!channel)
            return yield* new Refused({ status: 401, message: "Unknown channel token." });
          const now = Date.now();
          if (!channel.lastUsedAt || now - channel.lastUsedAt > LAST_USED_EVERY_MS)
            yield* sql`UPDATE agent_channels SET last_used_at=${now} WHERE id=${channel.id}`;
          const told = { ...c.req.valid("json"), channel: channel.id };
          // A finished run is for the phones alone: an open app follows the run itself, and builds
          // from before this kind would take it for something the agent sent.
          if (told.kind !== "finished") yield* attempt(() => publish(c.env, channel.userId, told));
          c.executionCtx.waitUntil(
            Effect.runPromise(
              notify(c.env, channel.userId, told).pipe(
                Effect.provideService(D1Client, sql),
                Effect.ignore,
              ),
            ),
          );
          return c.body(null, 202);
        }),
      ),
  );
  return app;
}

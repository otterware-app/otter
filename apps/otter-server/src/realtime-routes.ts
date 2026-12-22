import * as G from "effect/SchemaGetter";
import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { Hono } from "hono";
import type { App } from "./env.ts";

import * as S from "effect/Schema";
import { TUNNEL_CLOSE } from "@otter/contracts/relay";
import { retryingReset } from "./durable-objects.ts";
import * as store from "./store.ts";
import * as tunnel from "./tunnel.ts";
import { SESSION_HEADER } from "./user-hub.ts";
import { input, respond, Refused, hub } from "./route-input.ts";
export const realtimeRoutes = new Hono<App>();

realtimeRoutes.get("/events", (c) =>
  respond(
    c,
    Effect.gen(function* () {
      if (c.req.header("upgrade")?.toLowerCase() !== "websocket") {
        return yield* new Refused({ status: 426, message: "Expected a WebSocket upgrade." });
      }
      const { id, user } = c.var.session;
      const headers = new Headers(c.req.raw.headers);
      headers.set(SESSION_HEADER, id);
      return yield* retryingReset(
        () => hub(c.env, user.id),
        (target) => target.fetch(new Request(c.req.raw, { headers })),
      );
    }),
  ),
);

/**
 * What a tunnel may carry each way (tunnel.ts). The servers of the user's
 * IMAP mailboxes get enough for mail; any other host, only enough to check a
 * password before the mailbox is linked.
 */
const TUNNEL_BYTES = { linked: 200 * 2 ** 20, unlinked: 2 ** 20 };

/**
 * A TCP connection to a mail server, for the web app (tunnel.ts). Rate
 * limited per user with Workers' rate limiting bindings (wrangler.jsonc),
 * counted in memory at each Cloudflare location: no Durable Object or KV per
 * tunnel.
 */
realtimeRoutes.get(
  "/tunnel",
  input(
    "query",
    S.Struct({
      host: S.String,
      port: S.Unknown.pipe(
        S.decodeTo(S.Int, { decode: G.Number(), encode: G.passthroughSubtype() }),
      ),
    }),
  ),
  (c) =>
    respond(
      c,
      Effect.gen(function* () {
        if (c.req.header("upgrade")?.toLowerCase() !== "websocket") {
          return yield* new Refused({ status: 426, message: "Expected a WebSocket upgrade." });
        }
        const origin = c.req.header("origin");
        if (origin && origin !== c.env.APP_ORIGIN) {
          return yield* new Refused({ status: 403, message: "Not from the web app." });
        }
        const { host, port } = c.req.valid("query");
        const anywhere = c.env.TUNNEL_ALLOW_PRIVATE === "true";
        if (!anywhere && !tunnel.allowed(host, port, c.env.TUNNEL_TEST_TARGET)) {
          return yield* new Refused({ status: 400, message: "Only mail ports on public hosts." });
        }
        const userId = c.var.session.user.id;
        const servers = yield* store.imapServers(userId);
        const linked = servers.has(`${host.toLowerCase()}:${port}`);
        const limiter = linked ? c.env.TUNNEL_LIMIT : c.env.TUNNEL_UNLINKED_LIMIT;
        if (!(yield* attempt(() => limiter.limit({ key: userId }))).success) {
          return tunnel.refuse(
            TUNNEL_CLOSE.rateLimited,
            "Too many connections: try again in a minute",
          );
        }
        return yield* tunnel.open(host, port, linked ? TUNNEL_BYTES.linked : TUNNEL_BYTES.unlinked);
      }),
    ),
);

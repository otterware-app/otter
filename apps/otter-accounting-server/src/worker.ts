/**
 * Otter Accounting's API (https://accounting.otterware.app). It has no pages and no sign-in of
 * its own: the apps reach it as their Otter account, with a session the relay asks for
 * (`/api/auth/suite-session`, as Otter Drive's). A request for a workspace is checked against
 * the directory here, then answered by that workspace's own Durable Object.
 */

import {
  API_VERSION,
  MAX_PROOF_BYTES,
  apiErrorSchema,
  createWorkspaceSchema,
  proofSchema,
  updateWorkspaceSchema,
  type Actor,
  type ApiError,
  type BankApplication,
  type Workspace,
} from "@otter/contracts/accounting";
import {
  LedgerError,
  requestBody,
  acceptBankApplication,
  type StoredBankApplication,
} from "@otter/ledger";
import * as D1Client from "@effect/sql-d1/D1Client";
import { isSqlError } from "effect/sql/SqlError";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import * as Struct from "effect/Struct";

import * as Effect from "effect/Effect";
import { accountsSession } from "@otter/shared/accounts-session";
import { attempt, evaluate } from "@otter/shared/effects";
import * as directory from "./directory.ts";
import {
  CALLBACK_PATH,
  CONTEXT_HEADER,
  WorkspaceLedger,
  bankHost,
  type LedgerContext,
} from "./workspace.ts";

export { WorkspaceLedger };
const readCreate = requestBody(createWorkspaceSchema);
const readUpdate = requestBody(updateWorkspaceSchema);
const readProof = requestBody(
  S.Struct({ data: proofSchema.mapFields(Struct.pick(["name", "contentType", "sha256"])) }),
);
const readError = S.decodeUnknownOption(apiErrorSchema);
const feedList = S.mutable(S.Array(S.Unknown));
const readFeeds = S.decodeUnknownOption(
  S.Struct({ data: S.Union([feedList, S.Struct({ url: S.Null, feeds: feedList })]) }),
);

export interface Env {
  DB: D1Database;
  WORKSPACE: DurableObjectNamespace<WorkspaceLedger>;
  /** Otter Accounts' auth API: the only one that says whose an Otter session is. */
  OTTER_AUTH_URL: string;
  /** Proof files, each kept once per workspace under `<workspace>/<sha256>`. */
  PROOF: R2Bucket;
  /** This server's own address: where a bank sends the user back. */
  PUBLIC_URL: string;
  /** Seals what users bring for this server to use for them (`seal.ts`). A secret. */
  SECRETS_KEY?: string;
}

type App = {
  Bindings: Env;
  Variables: {
    run: <A, E>(effect: Effect.Effect<A, E, D1Client.D1Client>) => Promise<A>;
    actor: Actor;
    workspace: Workspace;
  };
};

/** Otter's web app calls from its own origin with a Bearer token, never a cookie. */
const APP_ORIGINS = new Set(["https://otter.otterware.app", "http://localhost:5833"]);

const error = (status: number, code: string, message: string) =>
  new HTTPException(status as 400, { message, cause: code });

const app = new Hono<App>();

app.use("*", (c, next) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const origin = c.req.header("origin");
      const allowed = origin && APP_ORIGINS.has(origin) ? origin : null;
      if (c.req.method === "OPTIONS")
        return new Response(null, {
          status: allowed ? 204 : 403,
          headers: allowed
            ? {
                "access-control-allow-origin": allowed,
                "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE",
                "access-control-allow-headers": "authorization, content-type",
                "access-control-max-age": "600",
                vary: "origin",
              }
            : {},
        });
      const sql = yield* D1Client.D1Client;
      c.set("run", (effect) =>
        Effect.runPromise(Effect.provideService(effect, D1Client.D1Client, sql)),
      );
      yield* attempt(() => next());
      if (allowed) {
        // A Durable Object's answer is immutable: copy it to add to its headers.
        c.res = new Response(c.res.body, c.res);
        c.res.headers.set("access-control-allow-origin", allowed);
        c.res.headers.set("access-control-expose-headers", "content-disposition");
        c.res.headers.append("vary", "origin");
      }
    }).pipe(Effect.provide(D1Client.layer({ db: c.env.DB }))),
  ),
);

app.onError((err, c) => {
  const answer = (status: number, code: string, message: string) =>
    c.json({ error: { code, message } } satisfies ApiError, status as 400);
  if (err instanceof HTTPException)
    return answer(err.status, typeof err.cause === "string" ? err.cause : "error", err.message);
  if (err instanceof LedgerError) return answer(err.status, err.code, err.message);
  console.error(isSqlError(err) ? err.reason.cause : err);
  return answer(500, "internal", "Otter Accounting couldn't do that. Try again.");
});

app.get("/", (c) => c.text("Otter Accounting"));

/**
 * An Accounting session for an Otter session. Only Otter Accounts says whose the token is; the
 * session made here ends with it, and within the hour either way.
 */
app.post("/api/auth/suite-session", (c) =>
  c.var.run(
    Effect.gen(function* () {
      const identity = yield* accountsSession(
        c.env.OTTER_AUTH_URL,
        c.req.header("authorization"),
      ).pipe(
        Effect.mapError(() =>
          error(502, "unavailable", "Otter Accounts is unavailable. Try again."),
        ),
      );
      if (!identity) return yield* Effect.fail(error(401, "unauthorized", "Not signed in."));
      const { user } = identity;
      return c.json(
        yield* directory.startSession(
          { id: user.id, email: user.email, name: user.name || user.email },
          identity.session.expiresAt.getTime(),
        ),
      );
    }),
  ),
);

const api = new Hono<App>();
const readBody = (request: Request | Response) =>
  attempt(() => request.json()).pipe(Effect.catch(() => Effect.succeed(null)));

api.use("*", (c, next) =>
  c.var.run(
    Effect.gen(function* () {
      const authorization = c.req.header("authorization");
      const actor = authorization?.startsWith("Bearer ")
        ? yield* directory.sessionActor(authorization.slice(7))
        : null;
      if (!actor) return yield* Effect.fail(error(401, "unauthorized", "Not signed in."));
      c.set("actor", actor);
      yield* attempt(() => next());
    }),
  ),
);

const applicationOf = (env: Env, kept: StoredBankApplication | null): BankApplication => ({
  appId: kept?.appId ?? null,
  redirectUrl: bankHost(env).redirectUrl,
});

/** The account's own Enable Banking application: one, for every workspace it owns. */
api.get("/bank", (c) =>
  c.var.run(
    Effect.gen(function* () {
      return c.json({
        data: applicationOf(c.env, yield* directory.bankApplication(c.var.actor.id)),
      });
    }),
  ),
);

api.put("/bank", (c) =>
  c.var.run(
    Effect.gen(function* () {
      const accepted = yield* acceptBankApplication(
        bankHost(c.env),
        c.var.actor.id,
        yield* readBody(c.req.raw),
      ).pipe(
        Effect.catchTag(
          "LedgerError",
          (failure) => Effect.fail(error(failure.status, failure.code, failure.message)),
          (failure) => Effect.fail(error(503, "unavailable", failure.message)),
        ),
      );
      yield* directory.setBankApplication(accepted);
      return c.json({ data: applicationOf(c.env, accepted) });
    }),
  ),
);

/** Taking it away ends every connection made with it, in each workspace the account owns. */
api.delete("/bank", (c) =>
  c.var.run(
    Effect.gen(function* () {
      const kept = yield* directory.bankApplication(c.var.actor.id);
      if (kept) {
        for (const id of yield* directory.ownedWithFeeds(c.var.actor.id)) {
          yield* attempt(() => ledgerOf(c.env, id).endFeeds(kept));
          yield* directory.setFeeds(id, false);
        }
        yield* directory.removeBankApplication(c.var.actor.id);
      }
      return c.json({ data: applicationOf(c.env, null) });
    }),
  ),
);

api.get("/workspaces", (c) =>
  c.var.run(
    Effect.gen(function* () {
      return c.json({ data: yield* directory.workspaces(c.var.actor.id) });
    }),
  ),
);

api.post("/workspaces", (c) =>
  c.var.run(
    Effect.gen(function* () {
      const input = yield* readBody(c.req.raw).pipe(
        Effect.flatMap((raw) => evaluate(() => readCreate(raw))),
      );
      const made = yield* directory.createWorkspace(c.var.actor.id, input);
      if (!made)
        return yield* Effect.fail(
          error(409, "limit", `You can have ${directory.MAX_WORKSPACES} workspaces of your own.`),
        );
      return c.json({ data: made }, 201);
    }),
  ),
);

for (const path of ["/workspaces/:id", "/workspaces/:id/*"])
  api.use(path, (c, next) =>
    c.var.run(
      Effect.gen(function* () {
        const found = yield* directory.workspace(c.var.actor.id, c.req.param("id") ?? "");
        // Not a member reads the same as not there: a workspace's id says nothing to anyone else.
        if (!found)
          return yield* Effect.fail(error(404, "not_found", "That workspace isn't there."));
        c.set("workspace", found);
        yield* attempt(() => next());
      }),
    ),
  );

const ledgerOf = (env: Env, id: string) => env.WORKSPACE.get(env.WORKSPACE.idFromName(id));

const ownerOnly = Effect.fnUntraced(function* (workspace: Workspace) {
  if (workspace.role !== "owner")
    return yield* Effect.fail(error(403, "forbidden", "Only the workspace's owner can do that."));
});

api.patch("/workspaces/:id", (c) =>
  c.var.run(
    Effect.gen(function* () {
      yield* ownerOnly(c.var.workspace);
      const { name } = yield* readBody(c.req.raw).pipe(
        Effect.flatMap((raw) => evaluate(() => readUpdate(raw))),
      );
      yield* directory.renameWorkspace(c.var.workspace.id, name);
      return c.json({ data: { ...c.var.workspace, name } });
    }),
  ),
);

api.delete("/workspaces/:id", (c) =>
  c.var.run(
    Effect.gen(function* () {
      yield* ownerOnly(c.var.workspace);
      // The ledger first: a directory row with no ledger can be deleted again, a ledger with no row can't be found.
      yield* attempt(() => ledgerOf(c.env, c.var.workspace.id).destroy());
      for (let cursor: string | undefined; ;) {
        const page = yield* attempt(() =>
          c.env.PROOF.list({ prefix: `${c.var.workspace.id}/`, cursor }),
        );
        if (page.objects.length)
          yield* attempt(() => c.env.PROOF.delete(page.objects.map((o) => o.key)));
        if (!page.truncated) break;
        cursor = page.cursor;
      }
      yield* directory.deleteWorkspace(c.var.workspace.id);
      return c.json({ data: null });
    }),
  ),
);

/** Asks a workspace's ledger, as someone the directory has checked. */
function askLedger(env: Env, id: string, context: LedgerContext, init: RequestInit, search = "") {
  return attempt(() =>
    ledgerOf(env, id).fetch(
      new Request(`https://ledger/${search}`, {
        ...init,
        headers: {
          ...(init.body ? { "content-type": "application/json" } : {}),
          [CONTEXT_HEADER]: encodeURIComponent(JSON.stringify(context)),
        },
      }),
    ),
  );
}

/** After a change to a workspace's connections: whether it has any, for the schedule. */
const noteFeeds = Effect.fnUntraced(function* (id: string, answer: Response) {
  if (!answer.ok) return;
  const raw = yield* attempt(() => answer.clone().json());
  const data = Option.getOrUndefined(readFeeds(raw))?.data;
  const feeds = Array.isArray(data) ? data : data?.feeds;
  if (feeds) yield* directory.setFeeds(id, feeds.length > 0);
});

const proofKey = (workspace: string, sha256: string) => `${workspace}/${sha256}`;

/**
 * A proof's bytes are this Worker's to keep (R2); the ledger keeps its description. The file
 * is the request's body, named in the query. The same bytes again are the same proof.
 */
api.post("/workspaces/:id/proofs", (c) =>
  c.var.run(
    Effect.gen(function* () {
      const { id, name, kind, currency, role } = c.var.workspace;
      if (role === "viewer")
        return yield* Effect.fail(
          error(403, "forbidden", "You can view this workspace, not change it."),
        );
      const bytes = yield* attempt(() => c.req.arrayBuffer());
      if (!bytes.byteLength)
        return yield* Effect.fail(error(400, "invalid", "That file is empty."));
      if (bytes.byteLength > MAX_PROOF_BYTES)
        return yield* Effect.fail(error(413, "too_large", "A proof can be 25 MB at most."));
      const sha256 = [
        ...new Uint8Array(yield* attempt(() => crypto.subtle.digest("SHA-256", bytes))),
      ]
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      const contentType = c.req.header("content-type") ?? "application/octet-stream";
      const asked = c.req.query();
      const key = proofKey(id, sha256);
      if (!(yield* attempt(() => c.env.PROOF.head(key))))
        yield* attempt(() => c.env.PROOF.put(key, bytes, { httpMetadata: { contentType } }));
      return yield* askLedger(
        c.env,
        id,
        { actor: c.var.actor, role, workspace: { name, kind, currency }, path: ["proofs"] },
        {
          method: "POST",
          body: JSON.stringify({
            name: asked.name,
            contentType,
            size: bytes.byteLength,
            sha256,
            source: asked.source,
            origin: asked.origin ? yield* evaluate((): unknown => JSON.parse(asked.origin!)) : null,
            entryId: asked.entry,
          }),
        },
      );
    }),
  ),
);

api.get("/workspaces/:id/proofs/:proof/content", (c) =>
  c.var.run(
    Effect.gen(function* () {
      const { id, name, kind, currency, role } = c.var.workspace;
      const found = yield* askLedger(
        c.env,
        id,
        {
          actor: c.var.actor,
          role,
          workspace: { name, kind, currency },
          path: ["proofs", c.req.param("proof")],
        },
        { method: "GET" },
      );
      if (!found.ok) return found;
      const raw = yield* attempt(() => found.json());
      const { data } = yield* evaluate(() => readProof(raw));
      const file = yield* attempt(() => c.env.PROOF.get(proofKey(id, data.sha256)));
      if (!file) return yield* Effect.fail(error(404, "not_found", "That proof's file is gone."));
      return new Response(file.body, {
        headers: {
          "content-type": data.contentType,
          // Shown by the app, never by this origin: a proof is someone else's file.
          "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(data.name)}`,
          "x-content-type-options": "nosniff",
          "cache-control": "private, no-store",
        },
      });
    }),
  ),
);

api.all("/workspaces/:id/*", (c) =>
  c.var.run(
    Effect.gen(function* () {
      const { id, name, kind, currency, role } = c.var.workspace;
      const url = new URL(c.req.url);
      const path = url.pathname
        .slice(`/api/${API_VERSION}/workspaces/${id}/`.length)
        .split("/")
        .filter(Boolean)
        .map(decodeURIComponent);
      const context: LedgerContext = {
        actor: c.var.actor,
        role,
        workspace: { name, kind, currency },
        path,
      };
      const method = c.req.method;
      const body =
        method === "GET" || method === "DELETE" ? undefined : yield* attempt(() => c.req.text());
      const connections = path[0] === "feeds" && method !== "GET";
      // What reaches a bank goes through the application of the account that owns the workspace.
      if (path[0] === "feeds" || path[0] === "banks")
        context.application = yield* directory.ownerApplication(id);
      // Completing a consent is this server's own step, when the bank sends the user back.
      if (connections && path[1] === "complete")
        return yield* Effect.fail(error(404, "not_found", "No such route."));
      if (connections && path.length === 1 && role !== "viewer") {
        context.state = crypto.randomUUID();
        yield* directory.keepConsent(context.state, {
          workspaceId: id,
          actor: c.var.actor,
          request: yield* evaluate((): unknown => JSON.parse(body || "null")),
        });
      }
      const answer = yield* askLedger(c.env, id, context, { method, body }, url.search);
      if (connections) yield* noteFeeds(id, answer);
      return answer;
    }),
  ),
);

const page = (title: string, text: string) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>` +
      `<body style="font:16px/1.5 system-ui;margin:20vh auto;max-width:28rem;padding:0 1.5rem;color:#2c2f31;background:#f8f5ec">` +
      `<h1 style="font-size:1.25rem;font-weight:600">${title}</h1><p>${text}</p>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
const plain = (text: string) =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).slice(0, 300);

/**
 * Where a bank sends the user back, in their browser, with no session of ours: the `state` it
 * carries is the consent this server kept, and is taken once.
 */
app.get(CALLBACK_PATH, (c) =>
  c.var.run(
    Effect.gen(function* () {
      const { code, state, error: refused, error_description: why } = c.req.query();
      const consent = state ? yield* directory.takeConsent(state) : null;
      if (!consent)
        return page("This link has run out", "Start the connection again from Otter Accounting.");
      if (refused || !code)
        return page(
          "Your bank wasn't connected",
          `${plain(why || refused || "Nothing came back from the bank.")} You can try again from Otter Accounting.`,
        );
      const workspace = yield* directory.workspace(consent.actor.id, consent.workspaceId);
      if (!workspace || workspace.role === "viewer")
        return page("Your bank wasn't connected", "You can no longer change that workspace.");
      const answer = yield* askLedger(
        c.env,
        workspace.id,
        {
          actor: consent.actor,
          role: workspace.role,
          workspace,
          path: ["feeds", "complete"],
          application: yield* directory.ownerApplication(workspace.id),
        },
        { method: "POST", body: JSON.stringify({ ...consent.request, code }) },
      );
      if (!answer.ok) {
        const failure = Option.getOrUndefined(readError(yield* readBody(answer)));
        return page("Your bank wasn't connected", plain(failure?.error.message ?? "Try again."));
      }
      yield* noteFeeds(workspace.id, answer);
      return page("Your bank is connected", "You can close this page and go back to Otter.");
    }),
  ),
);

app.route(`/api/${API_VERSION}`, api);
app.notFound((c) =>
  c.json({ error: { code: "not_found", message: "No such route." } } satisfies ApiError, 404),
);

export default {
  fetch: app.fetch,
  /** Four times a day, as often as a bank lets its accounts be read with nobody there. */
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      Effect.runPromise(syncFeeds(env).pipe(Effect.provide(D1Client.layer({ db: env.DB })))),
    );
  },
} satisfies ExportedHandler<Env>;

const syncFeeds = Effect.fn("Accounting.syncFeeds")(function* (env: Env) {
  const workspaces = yield* directory.workspacesWithFeeds();
  yield* Effect.forEach(
    workspaces,
    (id) =>
      Effect.gen(function* () {
        const application = yield* directory.ownerApplication(id);
        yield* attempt(() => ledgerOf(env, id).syncFeeds(application));
      }).pipe(
        Effect.catch((failure) =>
          Effect.sync(() =>
            console.error("bank sync", id, isSqlError(failure) ? failure.reason.cause : failure),
          ),
        ),
      ),
    { discard: true },
  );
});

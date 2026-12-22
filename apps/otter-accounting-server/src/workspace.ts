import { isSqlError } from "effect/sql/SqlError";
import type { SqlClient } from "effect/sql/SqlClient";
import * as SqliteClient from "@effect/sql-sqlite-do/SqliteClient";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Struct from "effect/Struct";
import * as Effect from "effect/Effect";
import { attempt, evaluate } from "@otter/shared/effects";
import { actorSchema, workspaceSchema, workspaceRoleSchema } from "@otter/contracts/accounting";
import * as S from "effect/Schema";
import { DurableObject } from "cloudflare:workers";
import {
  endFeeds,
  handleFeedRequest,
  handleLedgerRequest,
  openLedger,
  syncFeeds,
  type BankHost,
  type BankProvider,
  type LedgerRequest,
  migrateWith,
  type StoredBankApplication,
} from "@otter/ledger";

import { enableBanking } from "./enable-banking.ts";
import { open, seal } from "./seal.ts";
import type { Env } from "./worker.ts";

/**
 * Who asks and as what, checked by the Worker and sent with each request. `state`: what a bank
 * will send back with the user, when the request starts a connection.
 */
const ledgerContext = S.Struct({
  actor: actorSchema,
  role: workspaceRoleSchema,
  workspace: workspaceSchema.mapFields(Struct.pick(["name", "kind", "currency"])),
  path: S.mutable(S.Array(S.String)),
  state: S.mutableKey(S.optional(S.String)),
  application: S.mutableKey(
    S.optional(S.NullOr(S.Struct({ appId: S.String, sealedKey: S.String, owner: S.String }))),
  ),
});
const readContext = S.decodeUnknownSync(ledgerContext);
export type LedgerContext = typeof ledgerContext.Type;
export const CONTEXT_HEADER = "x-otter-ledger";

/**
 * One workspace's ledger, alone in this object's SQLite: nothing here can read another
 * workspace's lines, and export, restore and delete are of this object.
 */
/** Where the bank sends the user back, on this server. */
export const CALLBACK_PATH = "/api/feeds/callback";

/**
 * Bank connections as an Otter account's own Enable Banking application: they bring it, its key
 * is sealed for that account alone, and no application of Otterware's stands in.
 */
export function bankHost(env: Env): BankHost {
  let made: { sealedKey: string; provider: BankProvider } | null = null;
  const redirectUrl = `${env.PUBLIC_URL}${CALLBACK_PATH}`;
  return {
    redirectUrl,
    seal: (owner, privateKey) => seal(env.SECRETS_KEY, owner, privateKey),
    // Kept while the key is the same: the provider signs a token it then reuses.
    provider: Effect.fnUntraced(function* ({ appId, sealedKey, owner }: StoredBankApplication) {
      if (made?.sealedKey !== sealedKey)
        made = {
          sealedKey,
          provider: enableBanking({
            appId,
            privateKey: yield* open(env.SECRETS_KEY, owner, sealedKey),
            redirectUrl,
          }),
        };
      return made.provider;
    }),
  };
}

export class WorkspaceLedger extends DurableObject<Env> {
  private readonly runtime;
  private readonly ledger = openLedger();
  private bank;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const { storage } = ctx;
    this.runtime = ManagedRuntime.make(SqliteClient.layer({ storage }));
    // Keep each schema version atomic without eight async storage commits on a fresh object.
    const migrations = migrateWith((step) =>
      Effect.try({
        try: () =>
          storage.transactionSync(() =>
            this.runtime.runSync(Effect.withTracerEnabled(step, false)),
          ),
        catch: (cause) => {
          if (isSqlError(cause)) return cause;
          throw cause;
        },
      }),
    );
    void ctx.blockConcurrencyWhile(() => this.run(migrations));
    this.bank = bankHost(env);
  }

  private run<A, E>(effect: Effect.Effect<A, E, SqlClient>) {
    return this.runtime.runPromise(
      effect.pipe(
        // Bulk changes run thousands of statements. The object has no span exporter.
        Effect.withTracerEnabled(false),
        Effect.mapError((error) => {
          if (!isSqlError(error)) return error;
          console.error(error.reason.cause);
          return new Error("Ledger storage failed.");
        }),
      ),
    );
  }

  override fetch(request: Request): Promise<Response> {
    const { ledger, bank } = this;
    return this.run(
      Effect.gen(function* () {
        const context = yield* evaluate(() =>
          readContext(JSON.parse(decodeURIComponent(request.headers.get(CONTEXT_HEADER) ?? ""))),
        );
        const asked: LedgerRequest = {
          ...context,
          method: request.method,
          query: new URL(request.url).searchParams,
          body: request.body
            ? yield* attempt(() => request.json()).pipe(
                Effect.catch(() => Effect.succeed(undefined)),
              )
            : undefined,
        };
        const answer =
          (yield* handleFeedRequest(ledger, bank, {
            ...asked,
            state: context.state ?? "",
            now: Date.now(),
            application: context.application ?? null,
          })) ?? (yield* handleLedgerRequest(ledger, asked));
        if ("file" in answer)
          return new Response(answer.file.text, {
            headers: {
              "content-type": answer.file.type,
              "content-disposition": `attachment; filename="${answer.file.name}"`,
              "cache-control": "no-store",
            },
          });
        return Response.json(answer.body, {
          status: answer.status,
          headers: { "cache-control": "no-store" },
        });
      }),
    );
  }

  /** The schedule's sync of every connection here, through the owner's application. */
  syncFeeds(application: StoredBankApplication | null): Promise<void> {
    return this.run(
      syncFeeds(
        this.ledger,
        this.bank,
        application,
        { id: "bank-sync", name: "Bank sync" },
        Date.now(),
      ),
    );
  }

  /** The owner's application is going: its connections here end with it. */
  endFeeds(application: StoredBankApplication): Promise<void> {
    return this.run(endFeeds(this.ledger, this.bank, application));
  }

  /** The workspace was deleted: its ledger goes, all of it. */
  destroy(): Promise<void> {
    return this.run(attempt(() => this.ctx.storage.deleteAll()));
  }
}

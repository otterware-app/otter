import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { FetchHttpClient, HttpBody, HttpClient } from "effect/http";
import { attempt, evaluate } from "@otter/shared/effects";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  backendState,
  captureMailbox,
  httpCause,
  httpClient,
  logger,
  oauthTokens,
} from "@otter/core";

import { appInfo } from "../backend-protocol.ts";
import { sealSecret, unsealMany } from "./keychain.ts";

const tokenFile = S.StructWithRest(S.Struct({ accounts: S.Record(recordKey, S.Unknown) }), [
  S.Record(recordKey, S.Unknown),
]);
export const storedTokens = S.StructWithRest(
  S.Struct({
    accessToken: S.String,
    refreshToken: S.optional(S.NullOr(S.String)),
    expiresAt: S.Finite,
    scope: S.optional(S.NullOr(S.String)),
  }),
  [S.Record(recordKey, S.Unknown)],
);
export const optionalText = S.optional(S.String).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
const tokenResponse = S.Struct({
  access_token: S.NonEmptyString,
  id_token: optionalText,
  refresh_token: optionalText,
  expires_in: S.optional(S.Finite).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
  scope: optionalText,
});
const tokenFailure = S.Struct({ error: optionalText, error_description: optionalText }).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some({}))),
);
export type TokenResponse = typeof tokenResponse.Type;
const readTokenFailure = S.decodeUnknownEffect(tokenFailure);
const readTokenResponse = S.decodeUnknownEffect(tokenResponse);

export const oauthClient = Effect.map(httpClient, (client) =>
  client.pipe(
    HttpClient.transformResponse(
      Effect.provideService(FetchHttpClient.RequestInit, {
        credentials: "omit",
        redirect: "error",
      }),
    ),
    HttpClient.withScope,
  ),
);

export function postTokenForm<E>(
  url: string,
  params: Record<string, string>,
  refused: (failure: { status: number; code?: string; detail: string }) => E,
) {
  return Effect.scoped(
    Effect.gen(function* () {
      const client = yield* oauthClient;
      const response = yield* client
        .post(url, { body: HttpBody.urlParams(params) })
        .pipe(Effect.mapError(httpCause));
      const body = yield* response.json.pipe(Effect.orElseSucceed(() => ({})));
      const { error, error_description } = yield* readTokenFailure(body);
      const { status } = response;
      if (status < 200 || status >= 300 || error) {
        const detail = error_description || error || `HTTP ${status}`;
        return yield* Effect.fail(refused({ status, code: error, detail }));
      }
      return yield* readTokenResponse(body).pipe(
        Effect.mapError(() => new Error("The token endpoint returned an invalid response.")),
      );
    }),
  );
}

const readTokenFile = S.decodeUnknownEffect(S.fromJsonString(tokenFile));
class NoSignIns extends Data.TaggedError("NoSignIns") {}
export class SignInExpired extends Data.TaggedError("SignInExpired")<{ message: string }> {
  override readonly name = "Error";
}

export function oauthFile<T extends { accessToken: string; expiresAt: number }>(
  provider: "gmail" | "outlook",
  options: {
    schema: S.ConstraintDecoder<T>;
    accepts?: Effect.Effect<(tokens: T) => boolean, Error>;
    refresh: Parameters<typeof oauthTokens<T>>[1]["refresh"];
  },
) {
  const readTokens = S.decodeUnknownOption(S.fromJsonString(options.schema));
  const issuer = provider === "gmail" ? "Google" : "Microsoft";
  const file = () => path.join(appInfo().stateDir, `${issuer.toLowerCase()}-tokens.json`);
  const metadata = backendState<{
    fields: Record<string, unknown>;
    unreadable: Record<string, unknown>;
  }>(() => ({ fields: {}, unreadable: {} }));
  const tokens = oauthTokens<T>(provider, {
    refresh: options.refresh,
    read: Effect.fnUntraced(function* () {
      const store = new Map<string, T>();
      const header = yield* metadata;
      const contents = yield* attempt(() => fs.readFile(file(), "utf-8")).pipe(
        Effect.mapError((error): NoSignIns | Error =>
          "code" in error && error.code === "ENOENT" ? new NoSignIns() : error,
        ),
        Effect.catchTag("NoSignIns", () => Effect.succeed(null)),
      );
      if (contents === null) return store;
      const fileData = yield* readTokenFile(contents).pipe(
        Effect.mapError(() => new Error(`Couldn't open stored ${issuer} sign-ins.`)),
      );
      const { accounts, ...fields } = fileData;
      const unreadable = { ...accounts };
      const entries = Object.entries(accounts).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      );
      if (entries.length) {
        const [valid, plains] = yield* Effect.all(
          [options.accepts ?? Effect.void, unsealMany(entries.map(([, sealed]) => sealed))],
          { concurrency: "unbounded" },
        );
        for (const [index, [accountId]] of entries.entries()) {
          const plain = plains[index];
          const decoded = readTokens(plain);
          if (Option.isSome(decoded)) {
            delete unreadable[accountId];
            if (!valid || valid(decoded.value)) store.set(accountId, decoded.value);
            continue;
          }
          logger.warn("oauth", `Couldn't load stored ${issuer} sign-in`, { accountId });
        }
      }
      header.fields = fields;
      header.unreadable = unreadable;
      return store;
    }),
    atomicWrite: true,
    write: Effect.fnUntraced(function* (store: ReadonlyMap<string, T>) {
      const owner = captureMailbox();
      const destination = file();
      const { fields, unreadable } = yield* metadata;
      const accounts: Record<string, unknown> = { ...unreadable };
      for (const [accountId, tokens] of store) {
        yield* evaluate(owner.assertActive);
        accounts[accountId] = yield* sealSecret(JSON.stringify(tokens));
      }
      const body = JSON.stringify({ version: 1, ...fields, accounts }, null, 2);
      yield* evaluate(owner.assertActive);
      yield* attempt(() => fs.writeFile(`${destination}.tmp`, body, { mode: 0o600 }));
      yield* evaluate(owner.assertActive);
      yield* attempt(() => fs.rename(`${destination}.tmp`, destination));
      for (const id of store.keys()) delete unreadable[id];
    }, Effect.uninterruptible),
  });

  return {
    save: tokens.save,
    auth: {
      ...tokens.auth,
      load: Effect.fnUntraced(function* () {
        const owner = captureMailbox();
        const result = yield* Effect.result(tokens.auth.load());
        if (result._tag === "Failure") {
          yield* evaluate(owner.assertActive);
          logger.warn("oauth", `Couldn't open stored ${issuer} sign-ins.`);
        }
      }),
    },
  };
}

import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { attempt, evaluate } from "@otter/shared/effects";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { backendCache, captureMailbox, logger, oauthTokens } from "@otter/core";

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
const optionalText = S.optional(S.String).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
export const tokenResponse = S.Struct({
  access_token: S.String,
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
export const readTokenFailure = S.decodeUnknownEffect(tokenFailure);
export const readTokenResponse = S.decodeUnknownEffect(tokenResponse);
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
  const readTokens = S.decodeUnknownSync(options.schema);
  const issuer = provider === "gmail" ? "Google" : "Microsoft";
  const file = () => path.join(appInfo().stateDir, `${issuer.toLowerCase()}-tokens.json`);
  const metadata = backendCache<{
    fields: Record<string, unknown>;
    unreadable: Record<string, unknown>;
  }>(() => ({ fields: {}, unreadable: {} }));
  const tokens = oauthTokens<T>(provider, {
    refresh: options.refresh,
    read: () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const store = new Map<string, T>();
          const header = metadata();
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
          header.fields = fields;
          header.unreadable = { ...accounts };
          const entries = Object.entries(accounts).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          );
          if (!entries.length) return store;
          const [valid, plains] = yield* Effect.all(
            [options.accepts ?? Effect.void, unsealMany(entries.map(([, sealed]) => sealed))],
            { concurrency: "unbounded" },
          );
          for (const [index, [accountId]] of entries.entries()) {
            const plain = plains[index];
            if (plain) {
              try {
                const tokens = readTokens(JSON.parse(plain));
                delete header.unreadable[accountId];
                if (!valid || valid(tokens)) store.set(accountId, tokens);
                continue;
              } catch {
                // An unreadable grant needs another sign-in. Never log its contents.
              }
            }
            logger.warn("oauth", `Couldn't load stored ${issuer} sign-in`, { accountId });
          }
          return store;
        }),
      ),
    atomicWrite: true,
    write: (store) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const owner = captureMailbox();
          const destination = file();
          const { fields, unreadable } = metadata();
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
        }).pipe(Effect.uninterruptible),
      ),
  });

  return {
    save: tokens.save,
    auth: {
      ...tokens.auth,
      load: () =>
        Effect.runPromise(
          Effect.gen(function* () {
            const owner = captureMailbox();
            const result = yield* Effect.result(attempt(() => tokens.auth.load()));
            if (result._tag === "Failure") {
              yield* evaluate(owner.assertActive);
              // Let the rest of Mail open. A later write must still read the file successfully.
              logger.warn("oauth", `Couldn't open stored ${issuer} sign-ins.`);
            }
          }),
        ),
    },
  };
}

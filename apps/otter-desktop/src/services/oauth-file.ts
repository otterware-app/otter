import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { attempt, evaluate } from "@otter/shared/effects";
import { z } from "zod";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { backendCache, captureMailbox, logger, oauthTokens } from "@otter/core";

import { appInfo } from "../backend-protocol.ts";
import { sealSecret, unsealMany } from "./keychain.ts";

const tokenFile = z.looseObject({ accounts: z.record(z.string(), z.unknown()) });
export const storedTokens = z.looseObject({
  accessToken: z.string(),
  refreshToken: z.string().nullish(),
  expiresAt: z.number(),
  scope: z.string().nullish(),
});
export const tokenResponse = z.object({
  access_token: z.string(),
  id_token: z.string().optional().catch(undefined),
  refresh_token: z.string().optional().catch(undefined),
  expires_in: z.number().optional().catch(undefined),
  scope: z.string().optional().catch(undefined),
});
export const tokenFailure = z
  .object({
    error: z.string().optional().catch(undefined),
    error_description: z.string().optional().catch(undefined),
  })
  .catch({});
export class SignInExpired extends Data.TaggedError("SignInExpired")<{ message: string }> {
  override readonly name = "Error";
}

export function oauthFile<T extends { accessToken: string; expiresAt: number }>(
  provider: "gmail" | "outlook",
  options: {
    schema: z.ZodType<T>;
    accepts?: Effect.Effect<(tokens: T) => boolean, Error>;
    refresh: Parameters<typeof oauthTokens<T>>[1]["refresh"];
  },
) {
  const issuer = provider === "gmail" ? "Google" : "Microsoft";
  const file = () => path.join(appInfo().stateDir, `${issuer.toLowerCase()}-tokens.json`);
  const metadata = backendCache<{ fields: Record<string, unknown> }>(() => ({ fields: {} }));
  const tokens = oauthTokens<T>(provider, {
    refresh: options.refresh,
    read: () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const store = new Map<string, T>();
          const header = metadata();
          const contents = yield* attempt(() => fs.readFile(file(), "utf-8")).pipe(
            Effect.catch((error) =>
              "code" in error && error.code === "ENOENT"
                ? Effect.succeed(null)
                : Effect.fail(error),
            ),
          );
          if (contents === null) return store;
          const fileData = yield* evaluate(() => tokenFile.parse(JSON.parse(contents))).pipe(
            Effect.mapError(() => new Error(`Couldn't open stored ${issuer} sign-ins.`)),
          );
          const { accounts, ...fields } = fileData;
          header.fields = fields;
          const entries = Object.entries(accounts).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          );
          if (!entries.length) return store;
          const [valid, plains] = yield* Effect.all(
            [
              options.accepts ?? Effect.void,
              attempt(() => unsealMany(entries.map(([, sealed]) => sealed))),
            ],
            { concurrency: "unbounded" },
          );
          for (const [index, [accountId]] of entries.entries()) {
            const plain = plains[index];
            if (plain) {
              try {
                const tokens = options.schema.parse(JSON.parse(plain));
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
          const { fields } = metadata();
          const accounts: Record<string, string> = {};
          for (const [accountId, tokens] of store) {
            yield* evaluate(owner.assertActive);
            accounts[accountId] = yield* attempt(() => sealSecret(JSON.stringify(tokens)));
          }
          const body = JSON.stringify({ version: 1, ...fields, accounts }, null, 2);
          yield* evaluate(owner.assertActive);
          yield* attempt(() => fs.writeFile(`${destination}.tmp`, body, { mode: 0o600 }));
          yield* evaluate(owner.assertActive);
          yield* attempt(() => fs.rename(`${destination}.tmp`, destination));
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

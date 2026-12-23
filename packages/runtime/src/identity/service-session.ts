import { ProviderSignedOut } from "@otter/contracts/failures";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { Secrets } from "../services.ts";
import { backendState, captureBackend } from "../scope.ts";
import * as Clock from "effect/Clock";

const Session = Schema.Struct({
  user: Schema.NonEmptyString,
  token: Schema.NonEmptyString,
  expiresAt: Schema.Finite,
});
type Session = typeof Session.Type;
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Session));
type SessionSource = {
  key: string;
  signInMessage: string;
  user: () => { id: string } | null;
  exchange: () => Effect.Effect<unknown, Error>;
};

/** A 401 invalidates only the token that was refused. Concurrent callers share the exchange. */
export function serviceSession({ key, signInMessage, user, exchange }: SessionSource) {
  const local = backendState(() => {
    const access = Semaphore.makeUnsafe(1);
    let generation = 0;
    let pending: { owner: string; task: Effect.Effect<Session, Error> } | undefined;
    const signedOut = () => Effect.fail(new ProviderSignedOut({ message: signInMessage }));
    const read = (secrets: Effect.Success<typeof Secrets>) =>
      secrets.get(key).pipe(
        Effect.map((value) => Option.getOrUndefined(decode(value))),
        Effect.catch(() => Effect.succeed(undefined)),
      );

    const get = Effect.fn("Identity.serviceSession")(function* (refused?: string) {
      const owner = user()?.id;
      if (!owner) return yield* signedOut();
      const secrets = yield* Secrets;
      const version = generation;
      const active = captureBackend();
      const current = () => version === generation && user()?.id === owner && active();
      const renew = Effect.gen(function* () {
        if (!current()) return yield* signedOut();
        const { token, expiresAt } = yield* Effect.uninterruptible(
          exchange().pipe(
            Effect.flatMap(
              Schema.decodeUnknownEffect(
                Schema.Struct({ token: Schema.NonEmptyString, expiresAt: Schema.Finite }),
              ),
            ),
          ),
        );
        const next = { user: owner, token, expiresAt };
        if (!Schema.is(Session)(next)) return yield* signedOut();
        return yield* Semaphore.withPermit(
          access,
          Effect.uninterruptible(
            Effect.gen(function* () {
              if (!current()) return yield* signedOut();
              yield* secrets.set(key, JSON.stringify(next));
              if (!current()) {
                yield* secrets.delete(key);
                return yield* signedOut();
              }
              return next;
            }),
          ),
        );
      });
      const load = yield* Semaphore.withPermit(
        access,
        Effect.gen(function* () {
          if (!current()) return yield* signedOut();
          if (pending?.owner === owner) return pending.task;
          const saved = yield* read(secrets);
          if (!current()) return yield* signedOut();
          if (
            saved?.user === owner &&
            saved.token !== refused &&
            saved.expiresAt > (yield* Clock.currentTimeMillis) + 60_000
          )
            return Effect.succeed(saved);
          const task: Effect.Effect<Session, Error> = yield* Effect.cached(
            renew.pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  if (pending?.task === task) pending = undefined;
                }),
              ),
            ),
          );
          pending = { owner, task };
          return task;
        }),
      );
      const result = yield* load;
      if (!current()) return yield* signedOut();
      return result;
    });

    const clearIfChanged = Effect.gen(function* () {
      if (pending && pending.owner === user()?.id) return false;
      generation++;
      pending = undefined;
      const secrets = yield* Secrets;
      return yield* Semaphore.withPermit(
        access,
        Effect.gen(function* () {
          const saved = yield* read(secrets);
          if (saved && saved.user === user()?.id) return false;
          yield* secrets.delete(key);
          return true;
        }),
      );
    });
    return { get, clearIfChanged };
  });
  return {
    get: (refused?: string) => Effect.suspend(() => local.current().get(refused)),
    clearIfChanged: Effect.suspend(() => local.current().clearIfChanged),
  };
}

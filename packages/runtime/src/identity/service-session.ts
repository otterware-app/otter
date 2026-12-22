import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { attempt } from "../effects.ts";
import { platform, type Platform } from "../platform.ts";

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
  exchange: () => Effect.Effect<Omit<Session, "user">, Error>;
};

/** A 401 invalidates only the token that was refused. Concurrent callers share the exchange. */
export function serviceSession({ key, signInMessage, user, exchange }: SessionSource) {
  const access = Semaphore.makeUnsafe(1);
  let generation = 0;
  let pending: { owner: string; host: Platform; task: Effect.Effect<Session, Error> } | undefined;
  const signedOut = () => Effect.fail(new Error(signInMessage));
  const read = (host: Platform) =>
    attempt(() => host.secrets.get(key)).pipe(
      Effect.map((value) => Option.getOrUndefined(decode(value))),
      Effect.catch(() => Effect.succeed(undefined)),
    );

  const get = Effect.fn("Identity.serviceSession")(function* (refused?: string) {
    const owner = user()?.id;
    if (!owner) return yield* signedOut();
    const host = platform();
    const version = generation;
    const current = () => version === generation && user()?.id === owner && platform() === host;
    const renew = Effect.gen(function* () {
      if (!current()) return yield* signedOut();
      const { token, expiresAt } = yield* Effect.uninterruptible(exchange());
      const next = { user: owner, token, expiresAt };
      if (!Schema.is(Session)(next)) return yield* signedOut();
      return yield* Semaphore.withPermit(
        access,
        Effect.uninterruptible(
          Effect.gen(function* () {
            if (!current()) return yield* signedOut();
            yield* attempt(() => host.secrets.set(key, JSON.stringify(next)));
            if (!current()) {
              yield* attempt(() => host.secrets.delete(key));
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
        if (pending?.owner === owner && pending.host === host) return pending.task;
        const saved = yield* read(host);
        if (!current()) return yield* signedOut();
        if (
          saved?.user === owner &&
          saved.token !== refused &&
          saved.expiresAt > Date.now() + 60_000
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
        pending = { owner, host, task };
        return task;
      }),
    );
    const result = yield* load;
    if (!current()) return yield* signedOut();
    return result;
  });

  const clearIfChanged = Effect.gen(function* () {
    if (pending && pending.owner === user()?.id && pending.host === platform()) return false;
    generation++;
    pending = undefined;
    const host = platform();
    return yield* Semaphore.withPermit(
      access,
      Effect.gen(function* () {
        const saved = yield* read(host);
        if (saved && saved.user === user()?.id) return false;
        yield* attempt(() => host.secrets.delete(key));
        return true;
      }),
    );
  });
  return { get, clearIfChanged };
}

import * as S from "effect/Schema";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { attempt } from "./effects.ts";

const nonempty = S.NonEmptyString;
const Session = S.Struct({
  user: S.Struct({
    id: nonempty,
    email: nonempty,
    emailVerified: S.Literal(true),
    name: S.optional(S.NullOr(S.String)),
    image: S.optional(S.NullOr(S.String)),
  }),
  session: S.Struct({ id: S.optional(nonempty), expiresAt: nonempty }),
});
export class AccountsUnavailable extends Data.TaggedError("AccountsUnavailable")<{}> {}
const readSession = S.decodeUnknownResult(Session);

// A verified session, a signed-out user, and an unavailable Accounts service have distinct outcomes.
export const accountsSession = Effect.fn("Accounts.session")(function* (
  authUrl: string,
  authorization: string | undefined,
) {
  if (!authorization?.startsWith("Bearer ") || !authorization.slice(7).trim()) return null;
  const raw = yield* Effect.gen(function* () {
    const signal = yield* Effect.abortSignal;
    const response = yield* attempt(() =>
      fetch(authUrl + "/get-session", {
        headers: { authorization },
        redirect: "manual",
        signal,
      }),
    );
    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok) return yield* Effect.fail(new AccountsUnavailable());
    return yield* attempt(() => response.json());
  }).pipe(
    Effect.scoped,
    Effect.timeout(10_000),
    Effect.mapError(() => new AccountsUnavailable()),
  );
  const parsed = readSession(raw);
  if (parsed._tag === "Failure") return null;
  const { user, session } = parsed.success;
  const expiresAt = new Date(session.expiresAt);
  if (!(expiresAt.getTime() > Date.now())) return null;
  return { user, session: { id: session.id, expiresAt } };
});

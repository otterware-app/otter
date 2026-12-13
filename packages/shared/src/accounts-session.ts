import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { attempt } from "./effects.ts";

const Session = Schema.Struct({
  user: Schema.Struct({
    id: Schema.NonEmptyString,
    email: Schema.NonEmptyString,
    emailVerified: Schema.Literal(true),
    name: Schema.optional(Schema.NullOr(Schema.String)),
    image: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  session: Schema.Struct({
    id: Schema.optional(Schema.NonEmptyString),
    expiresAt: Schema.NonEmptyString,
  }),
});
const decode = Schema.decodeUnknownOption(Session);

export class AccountsUnavailable extends Data.TaggedError("AccountsUnavailable")<{}> {}

// A verified session, a signed-out user, and an unavailable Accounts service have distinct outcomes.
export const accountsSession = Effect.fn("Accounts.session")(function* (
  authUrl: string,
  authorization: string | undefined,
) {
  if (!authorization?.startsWith("Bearer ") || !authorization.slice(7).trim()) return null;
  const raw = yield* attempt(async (signal) => {
    const response = await fetch(authUrl + "/get-session", {
      headers: { authorization },
      redirect: "manual",
      signal,
    });
    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok) throw new AccountsUnavailable();
    return response.json();
  }).pipe(
    Effect.timeout(10_000),
    Effect.mapError(() => new AccountsUnavailable()),
  );
  const parsed = decode(raw);
  if (Option.isNone(parsed)) return null;
  const { user, session } = parsed.value;
  const expiresAt = new Date(session.expiresAt);
  if (!(expiresAt.getTime() > Date.now())) return null;
  return { user, session: { id: session.id, expiresAt } };
});

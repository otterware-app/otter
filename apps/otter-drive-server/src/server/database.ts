import * as D1 from "@effect/sql-d1/D1Client";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import type { Statement } from "effect/sql/Statement";
import type { Env } from "./types";

export function runDrive<A, E>(env: Env, program: Effect.Effect<A, E, D1.D1Client>) {
  return Effect.runPromise(program.pipe(Effect.provide(D1.layer({ db: env.DB }))));
}

const invalidRow = () => new Error("Invalid Drive database row");

export function decodeRows<A>(schema: S.ConstraintDecoder<A>) {
  const decode = S.decodeUnknownEffect(S.mutable(S.Array(schema)));
  return (statement: Statement<object>) =>
    statement.pipe(Effect.flatMap((rows) => decode(rows).pipe(Effect.mapError(invalidRow))));
}

export function decodeFirst<A>(schema: S.ConstraintDecoder<A>) {
  const decode = S.decodeUnknownEffect(schema);
  return (statement: Statement<object>) =>
    statement.pipe(
      Effect.flatMap(([row]) =>
        row === undefined ? Effect.succeed(null) : decode(row).pipe(Effect.mapError(invalidRow)),
      ),
    );
}

// Some operations can still use the row without reading this column.
// Keep malformed JSON distinct from a well-formed value with an invalid shape.
export const storedJson = S.UndefinedOr(S.NullOr(S.fromJsonString(S.Json))).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);

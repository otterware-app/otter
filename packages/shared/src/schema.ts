import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import * as G from "effect/SchemaGetter";

export function readableItems<A>(item: S.Decoder<A>) {
  const entry = S.NullOr(item).pipe(S.catchDecoding(() => Effect.succeed(Option.some(null))));
  return S.Array(entry).pipe(
    S.decodeTo(S.mutable(S.Array(S.toType(item))), {
      decode: G.transform((items) => items.filter((value) => value !== null)),
      encode: G.passthroughSubtype(),
    }),
  );
}

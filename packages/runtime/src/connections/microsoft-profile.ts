import { isProviderFailure } from "@otter/contracts/failures";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { evaluate } from "../effects.ts";
import * as Effect from "effect/Effect";
import { toBase64 } from "@otter/shared/bytes";
import { askGraph, askGraphBytes } from "./graph.ts";
const profileAnswer = S.Struct({
  displayName: S.optional(S.String).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
});

export const readProfile = Effect.fnUntraced(function* (
  accountId: string,
  assertActive: () => void,
): Effect.fn.Return<{ name?: string; picture?: string }, Error> {
  const me = yield* askGraph(profileAnswer, accountId, "/me?$select=displayName");
  yield* evaluate(assertActive);
  // No photo set (404), or a personal account's photo Graph won't serve.
  const bytes = yield* askGraphBytes(accountId, "/me/photos/64x64/$value").pipe(
    Effect.catchIf(isProviderFailure, () => Effect.succeed(null)),
  );
  const picture = bytes?.length ? `data:image/jpeg;base64,${toBase64(bytes)}` : undefined;
  return { name: me.displayName?.trim() || undefined, picture };
});

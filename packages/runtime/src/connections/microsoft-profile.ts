import { z } from "zod";
import { evaluate } from "../effects.ts";
import * as Effect from "effect/Effect";
import { toBase64 } from "@otter/shared/bytes";
import { GraphError, askGraph, askGraphBytes } from "./graph.ts";

export const readProfile = Effect.fnUntraced(function* (
  accountId: string,
  assertActive: () => void,
): Effect.fn.Return<{ name?: string; picture?: string }, Error> {
  const me = yield* askGraph(
    z.object({ displayName: z.string().optional().catch(undefined) }),
    accountId,
    "/me?$select=displayName",
  );
  yield* evaluate(assertActive);
  // No photo set (404), or a personal account's photo Graph won't serve.
  const bytes = yield* askGraphBytes(accountId, "/me/photos/64x64/$value").pipe(
    Effect.catch((err) => (err instanceof GraphError ? Effect.succeed(null) : Effect.fail(err))),
  );
  const picture = bytes?.length ? `data:image/jpeg;base64,${toBase64(bytes)}` : undefined;
  return { name: me.displayName?.trim() || undefined, picture };
});

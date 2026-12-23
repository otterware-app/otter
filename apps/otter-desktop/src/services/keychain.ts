import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { attempt } from "@otter/shared/effects";
import { UserError } from "@otter/core";

import { SECRETS_UNAVAILABLE } from "../backend-protocol.ts";
import { logger } from "../logger.ts";
import { requestMain } from "../main-link.ts";

const isUnavailable = S.is(S.Struct({ message: S.Literal(SECRETS_UNAVAILABLE) }));
function withKeychain<A>(request: () => Promise<A>) {
  return attempt(request).pipe(
    Effect.catchIf(isUnavailable, (error) => {
      logger.warn("secrets", "the keychain is unavailable");
      return Effect.fail(new UserError(error.message));
    }),
  );
}
export const sealSecret = (text: string) => withKeychain(() => requestMain("seal", { text }));

export const unsealMany = (items: string[]) =>
  withKeychain(() => requestMain("unsealMany", { items }));

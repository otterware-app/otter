import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { logger, type RuntimeMode } from "@otter/core/extension-kit";
import { type ConnectionFailure, type Gateway, holdsAll, read } from "./gateway.ts";
import { optionalString } from "./rows.ts";

const readMode = read(
  S.Struct({ session: S.optional(S.NullOr(S.Struct({ permissionMode: optionalString }))) }),
);

/**
 * Gives the gateway's session the agent's access. Only Full access picked on the session itself
 * lets OpenClaw change its own setup without asking: its config's exec policy doesn't.
 * Supervised takes that back, and leaves any other mode set on the gateway alone.
 */
export const matchAccess = Effect.fnUntraced(function* (
  { client, scopes }: Gateway,
  sessionKey: string,
  mode: RuntimeMode,
): Effect.fn.Return<void, ConnectionFailure> {
  if (!holdsAll(scopes)) return;
  if (mode === "full-access") {
    yield* client
      .request("sessions.patch", { key: sessionKey, permissionMode: "full" })
      .pipe(
        Effect.catchTag("ProviderRefused", () =>
          Effect.sync(() => logger.info("agent", "openclaw full access refused")),
        ),
      );
    return;
  }
  const { session } = yield* client.request("sessions.describe", { key: sessionKey }).pipe(
    readMode,
    Effect.catchTag(["ProviderRefused", "ProviderNotFound"], () =>
      Effect.succeed({ session: null }),
    ),
  );
  if (session?.permissionMode === "full")
    yield* client.request("sessions.patch", { key: sessionKey, permissionMode: null });
});

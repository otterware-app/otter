/**
 * Messages from varys while Otter is closed: this device's grant names Otter's relay
 * (`varys.relay.set`), with the token of an agent channel of the account's made for it, and
 * varys tells the relay which thread to read, never what's in it. The account's devices then
 * catch up (`ChatProvider.delivered`). It needs the Otter account; without one, varys is
 * followed only while Otter is open.
 */

import * as Effect from "effect/Effect";
import type { Varys } from "@generalpursuit/varys";
import {
  deleteAgentChannel,
  getOtterUser,
  logger,
  makeAgentChannel,
} from "@otter/core/extension-kit";

import { answered } from "./client.ts";
import type { VarysSettings } from "./settings.ts";

/** Names this device's grant a channel of the account's; nothing without the Otter account. */
export const registerRelay = Effect.fnUntraced(function* (
  current: Effect.Effect<boolean, Error>,
  varys: Varys,
  name: string,
) {
  const owner = getOtterUser();
  if (!owner || !(yield* current)) return;
  const { channel, token, relayUrl } = yield* makeAgentChannel(`varys · ${name}`);
  const discard = Effect.suspend(() =>
    getOtterUser() === owner ? deleteAgentChannel(channel.id).pipe(Effect.ignore) : Effect.void,
  );
  if (!(yield* current)) return yield* discard;
  yield* answered(() => varys.relay.set({ address: relayUrl, token }), token).pipe(
    Effect.onError(() => discard),
  );
  if (!(yield* current)) return yield* discard;
  logger.info("agent", "varys relay set");
  return channel.id;
}, Effect.uninterruptible);

/** Stops varys telling the relay, and deletes the channel; each is done as far as it can be. */
export const removeRelay = Effect.fnUntraced(function* (
  current: Effect.Effect<boolean, Error>,
  varys: Varys | null,
  settings: VarysSettings,
) {
  if (!(yield* current)) return;
  if (varys)
    yield* answered(() => varys.relay.remove()).pipe(
      Effect.catch(({ code }) =>
        Effect.sync(() => logger.info("agent", "varys relay not removed", { code })),
      ),
    );
  if (!(yield* current)) return;
  const channel = settings.relayChannel;
  if (!channel) return;
  yield* deleteAgentChannel(channel).pipe(
    Effect.orElseSucceed(() => logger.info("agent", "varys channel not deleted")),
  );
}, Effect.uninterruptible);

/**
 * Ends this device's grant in varys, which takes its relay with it, and deletes the channel.
 * False when varys couldn't be asked; a grant that's gone already is as good as ended.
 */
export const revokeGrant = Effect.fnUntraced(function* (
  current: Effect.Effect<boolean, Error>,
  varys: Varys | null,
  settings: VarysSettings,
) {
  if (!(yield* current)) return false;
  const revoked = varys
    ? yield* answered(() => varys.revoke()).pipe(
        Effect.as(true),
        Effect.catchTag("ProviderSignedOut", () => Effect.succeed(true)),
        Effect.catch(({ code }) =>
          Effect.sync(() => {
            logger.info("agent", "varys grant not revoked", { code });
            return false;
          }),
        ),
      )
    : true;
  if (!(yield* current)) return false;
  yield* removeRelay(current, null, settings);
  return revoked;
}, Effect.uninterruptible);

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
  attempt,
  deleteAgentChannel,
  getOtterUser,
  logger,
  makeAgentChannel,
} from "@otter/core/extension-kit";

import type { VarysSettings } from "./settings.ts";

/** Names this device's grant a channel of the account's; nothing without the Otter account. */
export const registerRelay = Effect.fnUntraced(function* (
  current: () => boolean,
  varys: Varys,
  name: string,
) {
  const owner = getOtterUser();
  if (!owner || !current()) return;
  const { channel, token, relayUrl } = yield* attempt(() => makeAgentChannel(`varys · ${name}`));
  const discard = Effect.suspend(() =>
    getOtterUser() === owner
      ? attempt(() => deleteAgentChannel(channel.id)).pipe(Effect.ignore)
      : Effect.void,
  );
  if (!current()) return yield* discard;
  const set = yield* attempt(() => varys.relay.set({ address: relayUrl, token })).pipe(
    Effect.onError(() => discard),
    Effect.mapError((error) => new Error(error.message.replaceAll(token, "[redacted]"))),
  );
  if (set.isErr() || !current()) {
    yield* discard;
    if (set.isErr())
      return yield* Effect.fail(new Error(set.error.message.replaceAll(token, "[redacted]")));
    return;
  }
  logger.info("agent", "varys relay set");
  return channel.id;
}, Effect.uninterruptible);

/** Stops varys telling the relay, and deletes the channel; each is done as far as it can be. */
export const removeRelay = Effect.fnUntraced(function* (
  current: () => boolean,
  varys: Varys | null,
  settings: VarysSettings,
) {
  if (!current()) return;
  const removed = varys
    ? yield* attempt(() => varys.relay.remove()).pipe(Effect.orElseSucceed(() => null))
    : undefined;
  if (!current()) return;
  if (removed === null) logger.info("agent", "varys relay not removed");
  else if (removed?.isErr())
    logger.info("agent", "varys relay not removed", { code: removed.error.code });
  const channel = settings.relayChannel;
  if (!channel) return;
  yield* attempt(() => deleteAgentChannel(channel)).pipe(
    Effect.orElseSucceed(() => logger.info("agent", "varys channel not deleted")),
  );
}, Effect.uninterruptible);

/**
 * Ends this device's grant in varys, which takes its relay with it, and deletes the channel.
 * False when varys couldn't be asked; a grant that's gone already is as good as ended.
 */
export const revokeGrant = Effect.fnUntraced(function* (
  current: () => boolean,
  varys: Varys | null,
  settings: VarysSettings,
) {
  if (!current()) return false;
  const revoked = varys
    ? yield* attempt(() => varys.revoke()).pipe(Effect.orElseSucceed(() => null))
    : undefined;
  if (!current()) return false;
  const failure = revoked?.isErr() && revoked.error.code !== "UNAUTHORIZED" ? revoked.error : null;
  if (revoked === null) logger.info("agent", "varys grant not revoked");
  else if (failure) logger.info("agent", "varys grant not revoked", { code: failure.code });
  yield* removeRelay(current, null, settings);
  return revoked !== null && !failure;
}, Effect.uninterruptible);

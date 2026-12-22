import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { platform } from "@otter/runtime/platform";
import { relayRequest } from "@otter/runtime/identity/otter-account";

const channel = S.Struct({
  id: S.String,
  label: S.String.pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(""))),
    S.withDecodingDefault(Effect.succeed("")),
  ),
  createdAt: S.Finite.pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(0))),
    S.withDecodingDefault(Effect.succeed(0)),
  ),
  lastUsedAt: S.NullOr(S.Finite).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(null))),
    S.withDecodingDefault(Effect.succeed(null)),
  ),
});
const listing = S.Struct({ channels: S.mutable(S.Array(channel)) });
const created = S.Struct({ channel, token: S.String });
const readListing = S.decodeUnknownEffect(listing);
const readCreated = S.decodeUnknownEffect(created);

export const agentChannels = Effect.gen(function* () {
  const response = yield* relayRequest<unknown>("GET", "/v1/agent-channels", undefined);
  const { channels } = yield* readListing(response);
  return { channels, relayUrl: platform().relayUrl };
});
export const makeAgentChannel = Effect.fnUntraced(function* (label: string) {
  const response = yield* relayRequest<unknown>("POST", "/v1/agent-channels", { label });
  const made = yield* readCreated(response);
  return { ...made, relayUrl: platform().relayUrl };
});
export const deleteAgentChannel = (id: string) =>
  relayRequest("DELETE", `/v1/agent-channels/${encodeURIComponent(id)}`, undefined).pipe(
    Effect.asVoid,
  );

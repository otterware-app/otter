import * as Effect from "effect/Effect";
import { attempt, evaluate } from "@otter/runtime/effects";
import { z } from "zod";
import { platform } from "@otter/runtime/platform";
import { relayRequest } from "@otter/runtime/identity/otter-account";

const channel = z.object({
  id: z.string(),
  label: z.string().catch(""),
  createdAt: z.number().catch(0),
  lastUsedAt: z.number().nullable().catch(null),
});
const listing = z.object({ channels: z.array(channel) });
const created = z.object({ channel, token: z.string() });
export const agentChannels = Effect.gen(function* () {
  const response = yield* attempt((signal) =>
    relayRequest<unknown>("GET", "/v1/agent-channels", undefined, signal),
  );
  const { channels } = yield* evaluate(() => listing.parse(response));
  return { channels, relayUrl: platform().relayUrl };
});
export const createChannel = Effect.fnUntraced(function* (label: string) {
  const response = yield* attempt((signal) =>
    relayRequest<unknown>("POST", "/v1/agent-channels", { label }, signal),
  );
  const made = yield* evaluate(() => created.parse(response));
  return { ...made, relayUrl: platform().relayUrl };
});
export const removeChannel = (id: string) =>
  attempt((signal) =>
    relayRequest("DELETE", `/v1/agent-channels/${encodeURIComponent(id)}`, undefined, signal),
  ).pipe(Effect.asVoid);
export const makeAgentChannel = (label: string) => Effect.runPromise(createChannel(label));
export const deleteAgentChannel = (id: string) => Effect.runPromise(removeChannel(id));

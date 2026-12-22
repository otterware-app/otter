import * as Effect from "effect/Effect";
import { evaluate } from "@otter/runtime/effects";
import { z } from "zod";
import { platform } from "@otter/runtime/platform";
import { relayRequestEffect } from "@otter/runtime/identity/otter-account";

const channel = z.object({
  id: z.string(),
  label: z.string().catch(""),
  createdAt: z.number().catch(0),
  lastUsedAt: z.number().nullable().catch(null),
});
const listing = z.object({ channels: z.array(channel) });
const created = z.object({ channel, token: z.string() });
export const agentChannels = Effect.gen(function* () {
  const response = yield* relayRequestEffect<unknown>("GET", "/v1/agent-channels", undefined);
  const { channels } = yield* evaluate(() => listing.parse(response));
  return { channels, relayUrl: platform().relayUrl };
});
export const makeAgentChannel = Effect.fnUntraced(function* (label: string) {
  const response = yield* relayRequestEffect<unknown>("POST", "/v1/agent-channels", { label });
  const made = yield* evaluate(() => created.parse(response));
  return { ...made, relayUrl: platform().relayUrl };
});
export const deleteAgentChannel = (id: string) =>
  relayRequestEffect("DELETE", `/v1/agent-channels/${encodeURIComponent(id)}`, undefined).pipe(
    Effect.asVoid,
  );

import * as S from "effect/Schema";
import { events } from "@otter/contracts/rpc/events";
import type { Events } from "@otter/contracts/events";
import { accountDataId } from "./account-copy.ts";
import { deviceInfo } from "./services.ts";

export function broadcast<K extends keyof Events>(
  channel: K,
  ...args: undefined extends Events[K] ? [params?: Events[K]] : [params: Events[K]]
): void {
  const owner = accountDataId();
  const data: unknown = args[0];
  const scoped = channel === "chats:changed" || channel.startsWith("agent:");
  const payload = scoped && owner && data && typeof data === "object" ? { ...data, owner } : data;
  const encode = S.encodeUnknownSync(S.toCodecIso(events[channel]));
  deviceInfo().broadcast(channel, encode(payload));
}

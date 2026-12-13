import type { Events } from "@otter/contracts/events";
import { accountDataId } from "./account-copy.ts";
import { platform } from "./platform.ts";

export function broadcast<K extends keyof Events>(
  channel: K,
  ...args: undefined extends Events[K] ? [params?: Events[K]] : [params: Events[K]]
): void {
  const owner = accountDataId();
  const data: unknown = args[0];
  const scoped = channel === "chats:changed" || channel.startsWith("agent:");
  platform().broadcast(
    channel,
    scoped && owner && data && typeof data === "object" ? { ...data, owner } : data,
  );
}

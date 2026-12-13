import { clientFor } from "@otter/client/bridge";
import { get } from "./chat-state.ts";

function addOwner(args: unknown[]) {
  const { owner } = get();
  const params = args[0];
  if (owner && !owner.legacy && params && typeof params === "object")
    args[0] = { ...params, owner: owner.id };
}

/** The owner travels only as far as core, alongside the request the agent understands. */
export function agentClientFor<Calls extends Record<keyof Calls, (...args: never[]) => unknown>>() {
  const invoke = clientFor<Calls>();
  return <K extends keyof Calls & string>(
    channel: K,
    ...args: Parameters<Calls[K]>
  ): Promise<ReturnType<Calls[K]>> => {
    addOwner(args);
    return invoke(channel, ...args);
  };
}

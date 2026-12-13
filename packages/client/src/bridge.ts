import type { Events } from "@otter/contracts/events";
import type { DesktopBridge } from "@otter/contracts";
import type { ClientCalls } from "@otter/contracts/operations";
import * as Effect from "effect/Effect";

const bridge = () => (globalThis as unknown as { desktopBridge: DesktopBridge }).desktopBridge;

function channelRequest<A>(channel: string, params: unknown) {
  return Effect.tryPromise({
    try: () => bridge().invoke<A>(channel, params),
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause), { cause })),
  }).pipe(Effect.withSpan(channel));
}

export function request<K extends keyof ClientCalls>(
  channel: K,
  ...args: Parameters<ClientCalls[K]>
) {
  return channelRequest<ReturnType<ClientCalls[K]>>(channel, args[0]);
}

export function clientFor<Calls extends Record<keyof Calls, (...args: never[]) => unknown>>() {
  return <K extends keyof Calls & string>(
    channel: K,
    ...args: Parameters<Calls[K]>
  ): Promise<ReturnType<Calls[K]>> => Effect.runPromise(channelRequest(channel, args[0]));
}

export const ipc = clientFor<ClientCalls>();

export function listenerFor<Messages>() {
  return <K extends keyof Messages & string>(
    channel: K,
    listener: (params: Messages[K]) => void,
  ): (() => void) => bridge().on(channel, (value) => listener(value as Messages[K]));
}

export const listen = listenerFor<Events>();

import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as S from "effect/Schema";
import type { Rpc, RpcClientError, RpcGroup } from "effect/rpc";
import type { DesktopBridge } from "@otter/contracts";
import type { Events } from "@otter/contracts/events";
import { OperationFailed } from "@otter/contracts/failures";
import type { ClientCalls } from "@otter/contracts/operations";
import { events } from "@otter/contracts/rpc/events";
import { Otter } from "@otter/contracts/rpc/groups";
import { requestClient } from "@otter/contracts/rpc/transport";

const bridge = () => (globalThis as unknown as { desktopBridge: DesktopBridge }).desktopBridge;
const call = requestClient(
  Otter,
  (message, respond) => bridge().rpc(message, respond),
  Scope.makeUnsafe(),
);
type Procedures = Rpc.ByTag<RpcGroup.Rpcs<typeof Otter>>;
type Failure<K> = K extends keyof Procedures
  ? Rpc.ErrorExit<Procedures[K]> | RpcClientError.RpcClientError
  : OperationFailed;

function channelRequest<A, K extends string>(
  channel: K,
  params: unknown,
): Effect.Effect<A, Failure<K>> {
  if (Otter.requests.has(channel)) return call(channel, params) as Effect.Effect<A, Failure<K>>;
  return Effect.tryPromise({
    try: () => bridge().shell!(channel, params),
    catch: (cause) =>
      new OperationFailed({ message: cause instanceof Error ? cause.message : String(cause) }),
  }) as Effect.Effect<A, Failure<K>>;
}

export function request<K extends keyof ClientCalls>(
  channel: K,
  ...args: Parameters<ClientCalls[K]>
) {
  return channelRequest<ReturnType<ClientCalls[K]>, K>(channel, args[0]);
}

export function clientFor<Calls extends Record<keyof Calls, (...args: never[]) => unknown>>() {
  return <K extends keyof Calls & string>(
    channel: K,
    ...args: Parameters<Calls[K]>
  ): Promise<ReturnType<Calls[K]>> =>
    Effect.runPromise(channelRequest<ReturnType<Calls[K]>, K>(channel, args[0]));
}

export const ipc = clientFor<ClientCalls>();

export function listen<K extends keyof Events>(channel: K, listener: (value: Events[K]) => void) {
  const decode = S.decodeUnknownOption(S.toCodecIso(events[channel]));
  return bridge().on(channel, (value) => {
    const decoded = decode(value);
    if (Option.isSome(decoded)) listener(decoded.value as Events[K]);
  });
}

export function eventStream<K extends keyof Events>(channel: K) {
  return Stream.callback<Events[K]>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => listen(channel, (value) => Queue.offerUnsafe(queue, value))),
      (unsubscribe) => Effect.sync(unsubscribe),
    ),
  );
}

export function listenerFor<Messages>() {
  return <K extends keyof Messages & string>(
    channel: K,
    listener: (params: Messages[K]) => void,
  ): (() => void) => bridge().on(channel, (value) => listener(value as Messages[K]));
}

import { BackendFailure } from "../failures.ts";
import * as Stream from "effect/Stream";
import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import * as S from "effect/Schema";
import { RpcClient, type RpcGroup, RpcMessage, type Rpc, type RpcSerialization } from "effect/rpc";

export type Input = RpcMessage.RequestEncoded | RpcMessage.InterruptEncoded | RpcMessage.AckEncoded;
export type Output = RpcMessage.ResponseExitEncoded | RpcMessage.ResponseChunkEncoded;
export type Respond = (response: Output) => void;
export type Port = (message: Input, respond: Respond) => void;

export const codecFor: RpcSerialization.CodecFor = S.toCodecIso;
const encodeDefect = S.encodeSync(S.Defect());

const encodeFailure = S.encodeSync(S.toCodecIso(BackendFailure));

export function failure(requestId: string | number, error: BackendFailure): Output {
  return {
    _tag: "Exit",
    requestId,
    exit: { _tag: "Failure", cause: [{ _tag: "Fail", error: encodeFailure(error) }] },
  };
}

export function defect(requestId: string | number, cause: unknown): Output {
  return RpcMessage.ResponseExitDieEncoded({
    requestId: RpcMessage.RequestId(requestId),
    encodedDefect: encodeDefect(cause),
  });
}

let sequence = 0;
export function connect<R extends Rpc.Any>(group: RpcGroup.RpcGroup<R>, send: Port) {
  return Effect.gen(function* () {
    const protocol = yield* RpcClient.Protocol.make((write) =>
      Effect.succeed({
        codecFor,
        supportsAck: true,
        supportsTransferables: false,
        send: (id, message) =>
          Effect.sync(() => {
            if (message._tag === "Eof" || message._tag === "Ping") return;
            send(message, (response) => {
              Effect.runFork(write(id, response));
            });
          }),
      }),
    );
    return yield* RpcClient.make(group, {
      flatten: true,
      generateRequestId: () => RpcMessage.RequestId(++sequence),
    }).pipe(Effect.provideService(RpcClient.Protocol, protocol));
  });
}

export function openClient<R extends Rpc.Any>(
  group: RpcGroup.RpcGroup<R>,
  send: Port,
  scope: Scope.Scope,
) {
  return Effect.runSync(Scope.provide(connect(group, send), scope));
}

export function requestClient<R extends Rpc.Any>(
  group: RpcGroup.RpcGroup<R>,
  send: Port,
  scope: Scope.Scope,
) {
  const client = openClient(group, send, scope);
  return (channel: string, params?: unknown) =>
    Effect.suspend(() => {
      const response: unknown = client(channel, params as never);
      const call = response as Effect.Effect<unknown, unknown> | Stream.Stream<unknown, unknown>;
      return Stream.isStream(call) ? Stream.runCollect(call) : call;
    });
}

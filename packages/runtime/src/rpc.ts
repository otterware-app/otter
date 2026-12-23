import { BackendScope } from "./background.ts";
import type { OperationRegistry } from "./operations.ts";
import { operationFailure, reportFailure } from "./support/operation-errors.ts";
import { BackendStopped } from "@otter/contracts/failures";
import { Backend } from "@otter/contracts/rpc/groups";
import { codecFor, failure, type Port, type Respond } from "@otter/contracts/rpc/transport";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import { RpcServer, RpcSchema, type RpcGroup, type Rpc } from "effect/rpc";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

export function serve<R extends Rpc.Any>(group: RpcGroup.RpcGroup<R>) {
  return Effect.gen(function* () {
    const run = Effect.runForkWith(yield* Effect.context<never>());
    const replies = new Map<number | string, Respond>();
    let receive: Parameters<RpcServer.Protocol["Service"]["run"]>[0];
    const disconnects = yield* Queue.unbounded<number>();
    const protocol = yield* RpcServer.Protocol.make((write) => {
      receive = write;
      return Effect.succeed({
        codecFor,
        disconnects,
        supportsAck: true,
        supportsNotifications: false,
        supportsTransferables: false,
        supportsSpanPropagation: true,
        initialMessage: Effect.succeed(Option.none()),
        clientIds: Effect.succeed(new Set([0])),
        end: () => Effect.void,
        send: (_, response) =>
          Effect.sync(() => {
            if (response._tag !== "Exit" && response._tag !== "Chunk") return;
            const respond = replies.get(response.requestId);
            if (response._tag === "Exit") replies.delete(response.requestId);
            respond?.(response);
          }),
      });
    });
    yield* RpcServer.make(group, {
      disableFatalDefects: true,
      spanPrefix: "ipc.handler",
      spanAttributes: { "sentry.op": "ipc.handler" },
    }).pipe(
      Effect.provideService(RpcServer.Protocol, protocol),
      Effect.forkScoped({ startImmediately: true }),
    );
    let closed = false;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        closed = true;
        for (const [id, respond] of replies) respond(failure(id, new BackendStopped()));
        replies.clear();
      }),
    );
    const port: Port = (message, respond) => {
      if (closed) {
        if (message._tag === "Request") respond(failure(message.id, new BackendStopped()));
        return;
      }
      if (message._tag === "Request") replies.set(message.id, respond);
      run(receive(0, message));
    };
    return port;
  });
}

function makeServer<R extends Rpc.AnyWithProps>(
  group: RpcGroup.RpcGroup<R>,
  registry: OperationRegistry,
): Effect.Effect<Port, never, Scope.Scope> {
  return Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const entries = Array.from(group.requests, ([tag, rpc]) => {
      const streaming = RpcSchema.isStreamSchema(rpc.successSchema);
      const handler = (payload: unknown, { requestId }: { requestId: string | number }) => {
        const action = registry.request(tag, payload, Number(requestId)).pipe(
          Effect.provideService(BackendScope, scope),
          Effect.mapError(operationFailure),
          Effect.tapCause((cause) =>
            Effect.sync(() => {
              if (!Cause.hasInterruptsOnly(cause)) reportFailure(tag, payload, Cause.squash(cause));
            }),
          ),
        );
        if (!streaming) return action;
        const check = registry.streamGuard(tag);
        return Stream.unwrap(
          Effect.map(action, (value) => {
            if (!Array.isArray(value)) throw new TypeError(`Expected a list from ${tag}.`);
            return Stream.transformPull(Stream.fromIterable(value, { chunkSize: 64 }), (pull) =>
              Effect.succeed(Effect.andThen(check, pull)),
            );
          }),
        );
      };
      return [tag, handler] as const;
    });
    const methods: Record<string, unknown> = Object.fromEntries(entries);
    const handlers = yield* group.toHandlers(
      methods as { [P in R as P["_tag"]]: Rpc.ToHandlerFn<P, never> },
    );
    return yield* serve(group).pipe(Effect.provideContext(handlers));
  }) as Effect.Effect<Port, never, Scope.Scope>;
}
export const serveBackend = (registry: OperationRegistry) => makeServer(Backend, registry);

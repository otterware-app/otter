import { failure, type Port } from "@otter/contracts/rpc/transport";
import { operationFailure } from "@otter/contracts/failures";
import { Otter } from "@otter/contracts/rpc/groups";
import { RpcSchema } from "effect/rpc";

export function testPort(run: (channel: string, params: never) => unknown): Port {
  return (message, respond) => {
    if (message._tag !== "Request") return;
    const { tag, id: requestId, payload } = message;
    const rpc = Otter.requests.get(tag);
    const resolve = (value: unknown) => {
      if (rpc && RpcSchema.isStreamSchema(rpc.successSchema)) {
        if (Array.isArray(value) && value.length)
          respond({ _tag: "Chunk", requestId, values: [value[0], ...value.slice(1)] });
        value = undefined;
      }
      respond({ _tag: "Exit", requestId, exit: { _tag: "Success", value } });
    };
    const reject = (error: unknown) =>
      respond(
        failure(
          requestId,
          operationFailure(error instanceof Error ? error : new Error(String(error))),
        ),
      );
    try {
      void Promise.resolve(run(tag, payload as never)).then(resolve, reject);
    } catch (error) {
      reject(error);
    }
  };
}

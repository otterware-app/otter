import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Cause from "effect/Cause";
import { evaluate } from "@otter/shared/effects";
import * as net from "node:net";
import * as tls from "node:tls";

import type { ByteStream } from "@otter/core";

const CONNECT_TIMEOUT_MS = 20_000;
const HIGH_WATER_BYTES = 1 << 20;

let trusted: string[] | undefined;
const ca = () =>
  (trusted ??= [
    ...new Set([...tls.getCACertificates("default"), ...tls.getCACertificates("system")]),
  ]);

function describe(err: NodeJS.ErrnoException, host: string, port: number): Error {
  switch (err.code) {
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return new Error(`Couldn't find the server ${host}.`);
    case "ECONNREFUSED":
      return new Error(`${host} refused the connection on port ${port}.`);
    case "ETIMEDOUT":
      return new Error(`${host} didn't answer on port ${port}.`);
    case "ECONNRESET":
      return new Error(`${host} closed the connection.`);
  }
  if (err.code?.startsWith("ERR_TLS_") || /CERT|SELF_SIGNED|UNABLE_TO/.test(err.code ?? "")) {
    return new Error(`${host}'s certificate isn't trusted: ${err.message}`);
  }
  return new Error(`Couldn't connect to ${host}: ${err.message}`);
}

function ready(socket: net.Socket, event: string, host: string, port: number) {
  return Effect.callback<void, Error>((resume) => {
    const finish = (error?: Error) => {
      socket.off(event, onReady).off("error", finish);
      resume(error ? Effect.fail(describe(error, host, port)) : Effect.void);
    };
    const onReady = () => finish();
    socket.once(event, onReady).once("error", finish);
    return Effect.sync(() => socket.off(event, onReady).off("error", finish));
  }).pipe(
    Effect.timeoutOrElse({
      duration: CONNECT_TIMEOUT_MS,
      orElse: () => {
        socket.destroy();
        return Effect.fail(
          describe(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }), host, port),
        );
      },
    }),
  );
}

export function connectMailSocket(
  host: string,
  port: number,
  opts: { tls: boolean },
): Promise<ByteStream> {
  return Effect.runPromise(
    Effect.gen(function* (): Effect.fn.Return<ByteStream, Error> {
      let socket: net.Socket = yield* evaluate(() =>
        opts.tls
          ? tls.connect({ host, port, servername: host, ca: ca() })
          : net.connect({ host, port }),
      );
      yield* ready(socket, opts.tls ? "secureConnect" : "connect", host, port);

      const chunks = yield* Queue.unbounded<Uint8Array, Error | null>();
      let queued = 0;
      const onData = (data: Buffer) => {
        Queue.offerUnsafe(chunks, new Uint8Array(data));
        queued += data.length;
        if (queued > HIGH_WATER_BYTES) socket.pause();
      };
      const onClose = () => Queue.failCauseUnsafe(chunks, Cause.fail(null));
      const onError = (err: Error) =>
        Queue.failCauseUnsafe(chunks, Cause.fail(describe(err, host, port)));
      const listen = (s: net.Socket) =>
        s.on("data", onData).on("close", onClose).on("error", onError);
      listen(socket);

      return {
        read: () =>
          Effect.runPromise(
            Queue.take(chunks).pipe(
              Effect.map((chunk) => {
                queued -= chunk.length;
                if (queued <= HIGH_WATER_BYTES && socket.isPaused()) socket.resume();
                return chunk;
              }),
              Effect.catch((error) => (error ? Effect.fail(error) : Effect.succeed(null))),
            ),
          ),
        write: (data) =>
          Effect.runPromise(
            Effect.callback<void, Error>((resume) => {
              socket.write(data, (err) =>
                resume(err ? Effect.fail(describe(err, host, port)) : Effect.void),
              );
            }),
          ),
        async startTls() {
          // Anything the server sent after its go-ahead would be unencrypted
          // bytes an attacker could have slipped in: refuse it.
          if (Queue.sizeUnsafe(chunks) > 0)
            throw new Error(`${host} sent data before STARTTLS completed.`);
          const plain = socket;
          plain.off("data", onData).off("close", onClose).off("error", onError);
          socket = tls.connect({ socket: plain, servername: host, ca: ca() });
          listen(socket);
          await Effect.runPromise(ready(socket, "secureConnect", host, port));
        },
        close() {
          socket.destroy();
        },
      };
    }),
  );
}

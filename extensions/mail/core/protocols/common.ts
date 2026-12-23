import { isMailProtocolError, MailProtocolError } from "@otter/runtime/connections/protocol-errors";
import type { MailServer } from "@otter/contracts/mail";
import { toBase64, utf8Encode } from "@otter/shared/bytes";
import type { ByteStream } from "@otter/runtime/platform";
import { Sockets } from "@otter/runtime/services";
import * as Effect from "effect/Effect";
export {
  MailProtocolError,
  protocolFailure,
  type MailErrorKind,
} from "@otter/runtime/connections/protocol-errors";

export type MailAuth = { user: string; pass: string } | { user: string; accessToken: string };

export type Connector = (
  host: string,
  port: number,
  opts: { tls: boolean; signal?: AbortSignal },
) => Promise<ByteStream>;

export interface ServerOptions extends Omit<MailServer, "security"> {
  security: MailServer["security"] | "none";
  auth: MailAuth;
  timeoutMs?: number;
  connect?: Connector;
}

export const DEFAULT_TIMEOUT_MS = 60_000;

export const openStream = Effect.fnUntraced(function* (options: ServerOptions) {
  const { connect, host, port } = options;
  const tls = options.security === "tls";
  const socket = connect
    ? Effect.tryPromise({
        try: async (signal) => {
          const stream = await connect(host, port, { tls, signal });
          if (signal.aborted) stream.close();
          return stream;
        },
        catch: (cause) => cause,
      })
    : (yield* Sockets).connect(host, port, tls);
  return yield* socket.pipe(
    Effect.mapError(
      (cause) =>
        new MailProtocolError(
          `Couldn't connect to ${host}:${port}: ${errorText(cause)}`,
          "network",
          { cause },
        ),
    ),
  );
});

const lost = (server: string, cause: unknown) =>
  new MailProtocolError(`Lost the connection to ${server}: ${errorText(cause)}`, "network", {
    cause,
  });

export function readChunk(stream: ByteStream, timeoutMs: number | null, server: string) {
  const read = Effect.tryPromise({
    try: () => stream.read(),
    catch: (cause) => (isMailProtocolError(cause) ? cause : lost(server, cause)),
  });
  return timeoutMs === null
    ? read
    : read.pipe(
        Effect.timeoutOrElse({
          duration: timeoutMs,
          orElse: () =>
            Effect.fail(new MailProtocolError(`${server} didn't answer in time.`, "timeout")),
        }),
      );
}

export const writeBytes = (stream: ByteStream, data: Uint8Array | string, server: string) =>
  Effect.tryPromise({
    try: () => stream.write(typeof data === "string" ? utf8Encode(data) : data),
    catch: (cause) => lost(server, cause),
  });

/** SASL PLAIN (RFC 4616): no authorization identity, then user and password. */
export const saslPlain = (user: string, pass: string): string =>
  toBase64(utf8Encode(`\0${user}\0${pass}`));

export const saslXoauth2 = (user: string, accessToken: string): string =>
  toBase64(utf8Encode(`user=${user}\x01auth=Bearer ${accessToken}\x01\x01`));

export const errorText = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

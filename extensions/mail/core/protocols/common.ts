import {
  type ProviderFailure,
  ProviderSignedOut,
  ProviderRateLimited,
  ProviderOffline,
  ProviderTimedOut,
  ProviderRefused,
} from "@otter/runtime/connections/provider-failure";
import { MailProtocolError } from "@otter/runtime/connections/protocol-errors";
export { MailProtocolError, type MailErrorKind } from "@otter/runtime/connections/protocol-errors";
import type { MailServer } from "@otter/contracts/mail";
import { toBase64, utf8Encode } from "@otter/shared/bytes";
import { platform, type ByteStream } from "@otter/runtime/platform";
import * as Effect from "effect/Effect";

export function protocolFailure(error: MailProtocolError): ProviderFailure {
  const code = "code" in error && typeof error.code === "string" ? error.code : undefined;
  const fields = { message: error.message, code };
  if (error.kind === "auth") return new ProviderSignedOut(fields);
  if (error.kind === "timeout") return new ProviderTimedOut(fields);
  if (error.kind === "network") {
    // The web tunnel refuses excess connections until another connection closes.
    return /Too many connections/i.test(error.message)
      ? new ProviderRateLimited({ ...fields, retryAt: null })
      : new ProviderOffline(fields);
  }
  if (code === "LIMIT" || code === "UNAVAILABLE" || code === "INUSE")
    return new ProviderRateLimited({ ...fields, retryAt: null });
  return new ProviderRefused(fields);
}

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

export const openStream = (options: ServerOptions) =>
  Effect.tryPromise({
    try: async (signal) => {
      const connect =
        options.connect ?? ((host, port, opts) => platform().connect(host, port, opts));
      const stream = await connect(options.host, options.port, {
        tls: options.security === "tls",
        signal,
      });
      if (signal.aborted) stream.close();
      return stream;
    },
    catch: (cause) =>
      new MailProtocolError(
        `Couldn't connect to ${options.host}:${options.port}: ${errorText(cause)}`,
        "network",
        { cause },
      ),
  });

const lost = (server: string, cause: unknown) =>
  new MailProtocolError(`Lost the connection to ${server}: ${errorText(cause)}`, "network", {
    cause,
  });

export function readChunk(stream: ByteStream, timeoutMs: number | null, server: string) {
  const read = Effect.tryPromise({
    try: () => stream.read(),
    catch: (cause) => (cause instanceof MailProtocolError ? cause : lost(server, cause)),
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

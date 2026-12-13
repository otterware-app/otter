import type { MailServer } from "@otter/contracts/mail";
import { toBase64, utf8Encode } from "../../runtime/bytes.ts";
import { platform, type ByteStream } from "../../runtime/platform.ts";
import { raceAbort, throwIfAborted } from "../../runtime/pool.ts";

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
  signal?: AbortSignal;
}

export const DEFAULT_TIMEOUT_MS = 60_000;

/** `tooLarge`: the server refused the message for its size, which only its sender can change. */
export type MailErrorKind = "auth" | "network" | "timeout" | "server" | "protocol" | "tooLarge";

export class MailProtocolError extends Error {
  constructor(
    message: string,
    readonly kind: MailErrorKind,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "MailProtocolError";
  }
}

export async function openStream(options: ServerOptions): Promise<ByteStream> {
  const { signal } = options;
  throwIfAborted(signal);
  const connect = options.connect ?? ((host, port, opts) => platform().connect(host, port, opts));
  const opening = connect(options.host, options.port, {
    tls: options.security === "tls",
    ...(signal ? { signal } : {}),
  }).catch((err: unknown) => {
    if (signal?.aborted) throw signal.reason ?? err;
    throw new MailProtocolError(
      `Couldn't connect to ${options.host}:${options.port}: ${errorText(err)}`,
      "network",
      { cause: err },
    );
  });
  if (!signal) return opening;
  const stream = await raceAbort(opening, signal, () => {
    void opening.then(
      (s) => s.close(),
      () => {},
    );
  });
  if (signal.aborted) {
    stream.close();
    throwIfAborted(signal);
  }
  return stream;
}

export async function readChunk(
  stream: ByteStream,
  timeoutMs: number | null,
  server: string,
): Promise<Uint8Array | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    if (timeoutMs === null) return;
    timer = setTimeout(() => {
      // Rejecting first wins the race against the read that closing ends.
      reject(new MailProtocolError(`${server} didn't answer in time.`, "timeout"));
      stream.close();
    }, timeoutMs);
  });
  try {
    return await Promise.race([stream.read(), timeout]);
  } catch (err) {
    if (err instanceof MailProtocolError) throw err;
    throw new MailProtocolError(`Lost the connection to ${server}: ${errorText(err)}`, "network", {
      cause: err,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function writeBytes(
  stream: ByteStream,
  data: Uint8Array | string,
  server: string,
): Promise<void> {
  try {
    await stream.write(typeof data === "string" ? utf8Encode(data) : data);
  } catch (err) {
    throw new MailProtocolError(`Lost the connection to ${server}: ${errorText(err)}`, "network", {
      cause: err,
    });
  }
}

/** SASL PLAIN (RFC 4616): no authorization identity, then user and password. */
export const saslPlain = (user: string, pass: string): string =>
  toBase64(utf8Encode(`\0${user}\0${pass}`));

export const saslXoauth2 = (user: string, accessToken: string): string =>
  toBase64(utf8Encode(`user=${user}\x01auth=Bearer ${accessToken}\x01\x01`));

export const errorText = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

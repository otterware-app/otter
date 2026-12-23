import { isMailProtocolError } from "@otter/runtime/connections/protocol-errors";
import * as Predicate from "effect/Predicate";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";
import { toBase64, utf8Decode, utf8Encode } from "@otter/shared/bytes";
import type { ByteStream } from "@otter/runtime/platform";
import {
  DEFAULT_TIMEOUT_MS,
  errorText,
  MailProtocolError,
  openStream,
  readChunk,
  saslPlain,
  saslXoauth2,
  writeBytes,
  type MailErrorKind,
  type ServerOptions,
} from "../common.ts";

export interface SmtpOptions extends ServerOptions {
  clientName?: string;
  /** How long to wait for the answer to a message: RFC 5321's 10 minutes. */
  dataTimeoutMs?: number;
}

const DATA_TIMEOUT_MS = 10 * 60_000;
const END_OF_DATA_LENGTH = "\r\n.\r\n".length;

export class SmtpError extends MailProtocolError {
  readonly _tag = "SmtpError";
  static is(error: unknown): error is SmtpError {
    return isMailProtocolError(error) && Predicate.isTagged(error, "SmtpError");
  }
  readonly code?: number;
  /** RFC 3463's status, when the server gives one: "5.7.8". */
  readonly enhancedCode?: string;
  readonly serverText?: string;
  /** Lost after the whole message went: the server may have taken it. */
  readonly uncertain: boolean;

  constructor(
    message: string,
    kind: MailErrorKind,
    details: { reply?: SmtpReply; cause?: unknown; uncertain?: boolean } = {},
  ) {
    super(message, kind, { cause: details.cause });
    this.name = "SmtpError";
    this.uncertain = details.uncertain ?? false;
    this.code = details.reply?.code;
    this.enhancedCode = details.reply?.text.match(/^([245]\.\d{1,3}\.\d{1,3})\b/)?.[1];
    this.serverText = details.reply?.text;
  }
}

export interface SmtpReply {
  code: number;
  text: string;
}

export interface SmtpEnvelope {
  from: string;
  to: string[];
}

export interface SmtpSendResult {
  accepted: string[];
  response: string;
}

export const connectSmtp = Effect.fnUntraced(function* (
  options: SmtpOptions,
): Effect.fn.Return<SmtpClient, SmtpError, Scope.Scope> {
  const client = yield* Effect.acquireRelease(
    openStream(options).pipe(
      Effect.mapError(asSmtpError),
      Effect.map((stream) => new SmtpClient(stream, options)),
    ),
    (client) => Effect.sync(() => client.close()),
    { interruptible: true },
  );
  yield* client.start().pipe(Effect.onError(() => Effect.sync(() => client.close())));
  return client;
});

export const sendMail = Effect.fnUntraced(function* (
  options: SmtpOptions,
  envelope: SmtpEnvelope,
  message: Uint8Array | string,
) {
  const client = yield* connectSmtp(options);
  return yield* client.send(envelope, message).pipe(Effect.ensuring(client.quit()));
}, Effect.scoped);

/** Replies are short (RFC 5321 allows 512 bytes a line): anything far beyond is a broken server. */
const MAX_LINE = 64 * 1024;
const MAX_REPLY_LINES = 1000;

export class SmtpClient {
  /** EHLO's extensions, upper-cased names: "SIZE" → "35882577", "AUTH" → "PLAIN LOGIN". */
  readonly extensions = new Map<string, string>();

  private buffer = new Uint8Array(0);
  private readonly timeoutMs: number;
  private readonly queue = Semaphore.makeUnsafe(1);
  private closed = false;

  constructor(
    private readonly stream: ByteStream,
    private readonly options: SmtpOptions,
  ) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  readonly start = Effect.fnUntraced({ self: this }, function* (): Effect.fn.Return<
    void,
    SmtpError
  > {
    yield* this.expect(yield* this.reply(), [220], "Connecting");
    yield* this.hello();
    if (this.options.security === "starttls") {
      if (!this.extensions.has("STARTTLS")) {
        return yield* Effect.fail(
          new SmtpError(`${this.options.host} doesn't offer STARTTLS.`, "protocol"),
        );
      }
      yield* this.command("STARTTLS", [220]);
      if (this.buffer.length > 0) {
        return yield* Effect.fail(
          new SmtpError(`${this.options.host} sent data before TLS.`, "protocol"),
        );
      }
      yield* Effect.tryPromise({
        try: () => this.stream.startTls(),
        catch: (cause) =>
          new SmtpError(`TLS with ${this.options.host} failed: ${errorText(cause)}`, "network", {
            cause,
          }),
      });
      yield* this.hello();
    }
    yield* this.login();
  });

  private readonly hello = Effect.fnUntraced({ self: this }, function* (): Effect.fn.Return<
    void,
    SmtpError
  > {
    const name = this.options.clientName ?? "[127.0.0.1]";
    yield* this.write(`EHLO ${name}\r\n`);
    let reply = yield* this.reply();
    if (reply.code >= 500) reply = yield* this.command(`HELO ${name}`, [250]);
    else yield* this.expect(reply, [250], "EHLO");
    this.extensions.clear();
    for (const line of reply.text.split("\n").slice(1)) {
      const [keyword = "", ...rest] = line.trim().split(/\s+/);
      const [extension = "", value] = keyword.split("=", 2);
      this.extensions.set(extension.toUpperCase(), [value, ...rest].filter(Boolean).join(" "));
    }
  });

  private readonly login = Effect.fnUntraced({ self: this }, function* (): Effect.fn.Return<
    void,
    SmtpError
  > {
    const { auth } = this.options;
    const mechanisms = new Set((this.extensions.get("AUTH") ?? "").toUpperCase().split(/\s+/));
    const kind: MailErrorKind = "auth";
    if ("accessToken" in auth) {
      const initial = saslXoauth2(auth.user, auth.accessToken);
      const reply = yield* this.command(`AUTH XOAUTH2 ${initial}`, [235, 334], kind);
      if (reply.code === 334) yield* this.command("", [235], kind);
    } else if (mechanisms.has("PLAIN")) {
      yield* this.command(`AUTH PLAIN ${saslPlain(auth.user, auth.pass)}`, [235], kind);
    } else if (mechanisms.has("LOGIN")) {
      yield* this.command("AUTH LOGIN", [334], kind);
      yield* this.command(toBase64(utf8Encode(auth.user)), [334], kind);
      yield* this.command(toBase64(utf8Encode(auth.pass)), [235], kind);
    } else {
      return yield* Effect.fail(
        new SmtpError(`${this.options.host} doesn't offer a way to log in.`, "auth"),
      );
    }
  });

  send(envelope: SmtpEnvelope, message: Uint8Array | string) {
    return this.queue.withPermit(
      this.transaction(envelope, message).pipe(
        Effect.onInterrupt(() => Effect.sync(() => this.close())),
      ),
    );
  }

  private readonly transaction = Effect.fnUntraced(
    { self: this },
    function* (
      envelope: SmtpEnvelope,
      message: Uint8Array | string,
    ): Effect.fn.Return<SmtpSendResult, SmtpError> {
      const raw = typeof message === "string" ? utf8Encode(message) : message;
      const parameters = yield* Effect.try({
        try: () => this.mailParameters(envelope, raw),
        catch: asSmtpError,
      });
      return yield* Effect.gen({ self: this }, function* () {
        yield* this.nameEnvelope(envelope, parameters);
        yield* this.command("DATA", [354]);
        const reply = yield* this.submit(raw);
        return { accepted: envelope.to, response: reply.text };
      }).pipe(
        Effect.tapError(() =>
          this.closed ? Effect.void : Effect.ignore(this.command("RSET", [250])),
        ),
      );
    },
  );

  private mailParameters(envelope: SmtpEnvelope, raw: Uint8Array): string[] {
    const international = [envelope.from, ...envelope.to].some((address) =>
      /[^\p{ASCII}]/u.test(address),
    );
    if (international && !this.extensions.has("SMTPUTF8")) {
      throw new SmtpError(
        `${this.options.host} can't send to or from international addresses.`,
        "server",
      );
    }
    const limit = Number(this.extensions.get("SIZE") ?? 0);
    if (limit > 0 && raw.length > limit) throw this.tooLarge();
    const parameters: string[] = [];
    if (this.extensions.has("SIZE")) parameters.push(`SIZE=${raw.length}`);
    if (this.extensions.has("8BITMIME") && raw.some((byte) => byte > 0x7f))
      parameters.push("BODY=8BITMIME");
    if (international) parameters.push("SMTPUTF8");
    return parameters;
  }

  private readonly nameEnvelope = Effect.fnUntraced(
    { self: this },
    function* (
      { from, to }: SmtpEnvelope,
      parameters: string[],
    ): Effect.fn.Return<void, SmtpError> {
      yield* this.command([`MAIL FROM:<${from}>`, ...parameters].join(" "), [250]).pipe(
        Effect.mapError(this.sizeRefused),
      );
      if (to.length === 0)
        return yield* Effect.fail(new SmtpError("The message has no recipients.", "protocol"));
      for (const address of to) {
        yield* this.command(`RCPT TO:<${address}>`, [250, 251]).pipe(
          Effect.mapError((err) =>
            err.code === undefined
              ? err
              : new SmtpError(`Couldn't send: ${address} was rejected`, "server", {
                  reply: { code: err.code, text: err.serverText ?? "" },
                }),
          ),
        );
      }
    },
  );

  private readonly submit = Effect.fnUntraced(
    { self: this },
    function* (raw: Uint8Array): Effect.fn.Return<SmtpReply, SmtpError> {
      const data = encodeData(raw);
      const beforeEnd = Math.max(0, data.length - END_OF_DATA_LENGTH);
      yield* this.write(data.subarray(0, beforeEnd));
      const answer = yield* this.endData(data.subarray(beforeEnd)).pipe(
        Effect.uninterruptible,
        Effect.mapError(
          (lost) => new SmtpError(lost.message, lost.kind, { cause: lost, uncertain: true }),
        ),
      );
      return yield* this.expect(answer, [250], "Sending").pipe(Effect.mapError(this.sizeRefused));
    },
  );

  private readonly endData = Effect.fnUntraced(
    { self: this },
    function* (marker: Uint8Array): Effect.fn.Return<SmtpReply, SmtpError> {
      yield* this.write(marker);
      return yield* this.reply(this.options.dataTimeoutMs ?? DATA_TIMEOUT_MS);
    },
  );

  private tooLarge(cause?: SmtpError): SmtpError {
    return new SmtpError(`The message is larger than ${this.options.host} accepts.`, "tooLarge", {
      cause,
      reply: cause?.code ? { code: cause.code, text: cause.serverText ?? "" } : undefined,
    });
  }

  /** RFC 1870: 552 to MAIL FROM (with SIZE) or to the message itself refuses its size. */
  private sizeRefused = (err: SmtpError) => (err.code === 552 ? this.tooLarge(err) : err);

  quit() {
    return this.queue.withPermit(
      Effect.suspend(() =>
        this.closed
          ? Effect.void
          : this.command("QUIT", [221]).pipe(
              Effect.ignore,
              Effect.ensuring(Effect.sync(() => this.close())),
            ),
      ),
    );
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stream.close();
  }

  private readonly command = Effect.fnUntraced(
    { self: this },
    function* (
      line: string,
      expected: number[],
      kind: MailErrorKind = "server",
    ): Effect.fn.Return<SmtpReply, SmtpError> {
      yield* this.write(`${line}\r\n`);
      // Never echo credentials into an error.
      const name =
        /^AUTH\b/i.test(line) || kind === "auth" ? "Logging in" : line.split(/[\s:]/)[0]!;
      return yield* this.expect(yield* this.reply(), expected, name, kind);
    },
  );

  private readonly expect = Effect.fnUntraced(
    { self: this },
    function* (
      reply: SmtpReply,
      expected: number[],
      name: string,
      kind: MailErrorKind = "server",
    ): Effect.fn.Return<SmtpReply, SmtpError> {
      if (expected.includes(reply.code)) return reply;
      const errorKind = kind === "auth" && reply.code < 500 ? "server" : kind;
      return yield* Effect.fail(
        new SmtpError(`${name} failed: ${reply.code} ${reply.text}`, errorKind, { reply }),
      );
    },
  );

  private readonly reply = Effect.fnUntraced(
    { self: this },
    function* (timeoutMs?: number): Effect.fn.Return<SmtpReply, SmtpError> {
      const lines: string[] = [];
      for (;;) {
        const line = yield* this.readLine(timeoutMs ?? this.timeoutMs);
        if (lines.length >= MAX_REPLY_LINES) {
          this.close();
          return yield* Effect.fail(
            new SmtpError(`${this.options.host} sent a reply that never ends.`, "protocol"),
          );
        }
        const match = /^(\d{3})([ -]?)(.*)$/.exec(line);
        if (!match) {
          this.close();
          return yield* Effect.fail(
            new SmtpError(`${this.options.host} sent something unexpected: ${line}`, "protocol"),
          );
        }
        lines.push(match[3]!);
        if (match[2] !== "-") return { code: Number(match[1]), text: lines.join("\n") };
      }
    },
  );

  private readonly readLine = Effect.fnUntraced(
    { self: this },
    function* (timeoutMs: number): Effect.fn.Return<string, SmtpError> {
      for (;;) {
        const lf = this.buffer.indexOf(10);
        if (lf >= 0) {
          const line = utf8Decode(this.buffer.subarray(0, lf)).replace(/\r$/, "");
          this.buffer = this.buffer.slice(lf + 1);
          return line;
        }
        if (this.buffer.length > MAX_LINE) {
          this.close();
          return yield* Effect.fail(
            new SmtpError(`${this.options.host} sent a line that never ends.`, "protocol"),
          );
        }
        const chunk = yield* readChunk(this.stream, timeoutMs, this.options.host).pipe(
          Effect.mapError(asSmtpError),
          Effect.tapError(() => Effect.sync(() => this.close())),
        );
        if (!chunk) {
          this.close();
          return yield* Effect.fail(
            new SmtpError(`${this.options.host} closed the connection.`, "network"),
          );
        }
        const joined = new Uint8Array(this.buffer.length + chunk.length);
        joined.set(this.buffer);
        joined.set(chunk, this.buffer.length);
        this.buffer = joined;
      }
    },
  );

  private readonly write = Effect.fnUntraced(
    { self: this },
    function* (data: string | Uint8Array): Effect.fn.Return<void, SmtpError> {
      if (this.closed)
        return yield* Effect.fail(
          new SmtpError(`The connection to ${this.options.host} is closed.`, "network"),
        );
      yield* writeBytes(this.stream, data, this.options.host).pipe(
        Effect.mapError(asSmtpError),
        Effect.tapError(() => Effect.sync(() => this.close())),
      );
    },
  );
}

export function encodeData(message: Uint8Array): Uint8Array {
  const size = stuff(message, null);
  const out = new Uint8Array(size);
  stuff(message, out);
  return out;
}

/** Writes into `out` (or only counts, without one); returns the length. */
function stuff(message: Uint8Array, out: Uint8Array | null): number {
  let n = 0;
  const emit = (byte: number) => {
    if (out) out[n] = byte;
    n++;
  };
  let lineStart = true;
  for (let i = 0; i < message.length; i++) {
    const byte = message[i]!;
    if (byte === 13 || byte === 10) {
      if (byte === 13 && message[i + 1] === 10) i++;
      emit(13);
      emit(10);
      lineStart = true;
      continue;
    }
    if (lineStart && byte === 46) emit(46);
    emit(byte);
    lineStart = false;
  }
  if (!lineStart) {
    emit(13);
    emit(10);
  }
  emit(46);
  emit(13);
  emit(10);
  return n;
}

function asSmtpError(err: unknown): SmtpError {
  if (SmtpError.is(err)) return err;
  if (isMailProtocolError(err)) return new SmtpError(err.message, err.kind, { cause: err });
  return new SmtpError(errorText(err), "network", { cause: err });
}

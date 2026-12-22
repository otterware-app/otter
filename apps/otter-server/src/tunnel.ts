// Use a plain Worker: long-lived IMAP IDLE connections would incur Durable Object wall-clock billing.
// TLS runs inside the tunnel; the relay carries ciphertext after any STARTTLS greeting.

import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { attempt, evaluate } from "@otter/shared/effects";
import { connect } from "cloudflare:sockets";
import { TUNNEL_CLOSE } from "@otter/contracts/relay";

const PORTS = new Set([143, 993, 465, 587]);

/** Closed after this long without a byte either way (IDLE re-issues every 25 minutes). */
const IDLE_MS = 30 * 60_000;

const BACKLOG_BYTES = 8 * 2 ** 20;

const DOWN_RATE = 4 * 2 ** 20;
const DOWN_BURST = 8 * 2 ** 20;

const DNS_NAME =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;
const OCTET = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

function isPrivateIPv4([a, b]: number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b! >= 64 && b! < 128) ||
    (a === 169 && b === 254) ||
    (a === 172 && b! >= 16 && b! < 32) ||
    (a === 192 && (b === 168 || b === 0)) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

/**
 * Whether the tunnel may reach `host:port`: a mail port, on a DNS name or a
 * public IPv4 address (no IPv6 literals, no localhost). A DNS name is only
 * checked by its spelling: what it resolves to is up to connect(), which
 * refuses Cloudflare's, private and loopback addresses. `testTarget`
 * ("host:port") is let through regardless; only tests set it.
 */
export function allowed(host: string, port: number, testTarget?: string): boolean {
  if (testTarget && `${host}:${port}` === testTarget) return true;
  if (!PORTS.has(port) || !DNS_NAME.test(host)) return false;
  const labels = host.toLowerCase().split(".");
  if (labels.at(-1) === "localhost") return false;
  if (!/^(0x[0-9a-f]*|\d+)$/.test(labels.at(-1)!)) return true;
  return (
    labels.length === 4 && labels.every((l) => OCTET.test(l)) && !isPrivateIPv4(labels.map(Number))
  );
}

export function refuse(code: number, reason: string): Response {
  const { 0: client, 1: ws } = new WebSocketPair();
  ws.accept();
  ws.close(code, reason);
  return new Response(null, { status: 101, webSocket: client });
}

export const open = Effect.fnUntraced(function* (host: string, port: number, maxBytes: number) {
  const { 0: client, 1: ws } = new WebSocketPair();
  ws.binaryType = "arraybuffer";
  ws.accept();
  const socket = yield* evaluate(() =>
    connect({ hostname: host, port }, { secureTransport: "off", allowHalfOpen: false }),
  );
  const writer = socket.writable.getWriter();
  const started = Date.now();
  let last = started;
  let up = 0;
  let down = 0;
  let backlog = 0;
  const frames = yield* Queue.unbounded<Uint8Array>();
  const closed = yield* Deferred.make<{ code: number; reason: string }>();
  const finish = (code: number, reason: string) =>
    Deferred.doneUnsafe(closed, Effect.succeed({ code, reason }));
  ws.addEventListener("message", ({ data }) => {
    if (Deferred.isDoneUnsafe(closed)) return;
    if (typeof data === "string") return finish(1003, "Binary frames only");
    const bytes = new Uint8Array(data);
    up += bytes.byteLength;
    backlog += bytes.byteLength;
    last = Date.now();
    if (up > maxBytes) return finish(TUNNEL_CLOSE.limit, "Byte limit reached");
    if (backlog > BACKLOG_BYTES) return finish(TUNNEL_CLOSE.backlog, "Sending too fast");
    Queue.offerUnsafe(frames, bytes);
  });
  ws.addEventListener("close", () => finish(1000, "Closed"));
  ws.addEventListener("error", () => finish(1000, "Closed"));
  const upload = Effect.forever(
    Effect.gen(function* () {
      const bytes = yield* Queue.take(frames);
      yield* attempt(() => writer.write(bytes));
      backlog -= bytes.byteLength;
    }),
  );
  const idle = Effect.gen(function* () {
    for (;;) {
      const left = last + IDLE_MS - Date.now();
      if (left <= 0) return { code: TUNNEL_CLOSE.idle, reason: "Idle" };
      yield* Effect.sleep(left);
    }
  });
  const download = Effect.gen(function* () {
    const failed = yield* attempt(() => socket.opened).pipe(
      Effect.as(null),
      Effect.catch((error) =>
        Effect.succeed({
          code: TUNNEL_CLOSE.connectFailed,
          reason: `Couldn't connect: ${String(error)}`.slice(0, 120),
        }),
      ),
    );
    if (failed) return failed;
    yield* evaluate(() => ws.send("open"));
    const reader = socket.readable.getReader();
    let credit = DOWN_BURST;
    let refilled = Date.now();
    for (;;) {
      const chunk = yield* attempt(() => reader.read());
      if (chunk.done) return { code: 1000, reason: "Closed by the server" };
      down += chunk.value.byteLength;
      last = Date.now();
      if (down > maxBytes) return { code: TUNNEL_CLOSE.limit, reason: "Byte limit reached" };
      yield* evaluate(() => ws.send(chunk.value));
      credit =
        Math.min(DOWN_BURST, credit + ((last - refilled) / 1000) * DOWN_RATE) -
        chunk.value.byteLength;
      refilled = last;
      if (credit < 0) yield* Effect.sleep((-credit / DOWN_RATE) * 1000);
    }
  });
  // The socket lives beyond the upgrade response. Either side closing ends both pumps.
  yield* Effect.forkDetach(
    Effect.gen(function* () {
      const { code, reason } = yield* Effect.raceAllFirst([
        Deferred.await(closed),
        idle,
        upload,
        download,
      ]).pipe(Effect.orElseSucceed(() => ({ code: TUNNEL_CLOSE.lost, reason: "Connection lost" })));
      finish(code, reason);
      yield* evaluate(() => ws.close(code, reason)).pipe(Effect.ignore);
      console.log("tunnel", {
        host,
        port,
        maxBytes,
        code,
        up,
        down,
        seconds: Math.round((Date.now() - started) / 1000),
      });
      yield* attempt(() => socket.close()).pipe(Effect.ignore);
    }),
    { startImmediately: true },
  );
  return new Response(null, { status: 101, webSocket: client });
});

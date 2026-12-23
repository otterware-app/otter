/**
 * `codex app-server` over stdio: newline-delimited JSON, JSON-RPC shaped but
 * without the "jsonrpc" field. `{id, method, params}` is a request (either
 * direction), `{method, params}` a notification, `{id, result|error}` a
 * response. Protocol types: `codex app-server generate-ts --out <dir>`.
 */

import * as S from "effect/Schema";
import * as Option from "effect/Option";
import { recordKey } from "@otter/contracts/formats";
import * as Data from "effect/Data";
import * as Cause from "effect/Cause";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import {
  OperationFailed,
  ProviderTimedOut,
  ProviderOffline,
  type ProviderFailure,
} from "@otter/contracts/failures";
import { attempt, evaluate, subscribe, providerFailure } from "@otter/core/extension-kit";
import type { Readable } from "node:stream";
import { once } from "node:events";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { ensureShellPath, logger } from "@otter/otter-desktop/extension-kit";

import type { CodexSettings } from "./settings.ts";

import { REQUEST_TIMEOUT_MS } from "./timeouts.ts";

const initialized = S.Struct({
  userAgent: S.optional(S.String).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
});
const readInitialized = S.decodeUnknownEffect(initialized);

export type Notification = { method: string; params: Record<string, unknown> };
export type ServerRequest = Notification & { id: number | string };

type RequestFailure = OperationFailed | ProviderFailure;

export class CodexSpawnError extends Data.TaggedError("CodexSpawnError")<{ message: string }> {}

const frame = S.Struct({
  id: S.optional(S.NullOr(S.Union([S.Finite, S.String]))),
  method: S.optional(S.String),
  params: S.optional(S.NullOr(S.Record(recordKey, S.Unknown))),
  result: S.optional(S.Unknown),
  error: S.optional(
    S.NullOr(
      S.Struct({
        message: S.optional(S.String).pipe(
          S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
        ),
      }),
    ),
  ),
});
const readFrame = S.decodeUnknownOption(frame);

function lines(pipe: Readable) {
  return Stream.callback<string, Error>((queue) =>
    subscribe(() => {
      const accept = (chunk: string) => {
        Queue.offerUnsafe(queue, chunk);
      };
      const end = () => {
        Queue.endUnsafe(queue);
      };
      const fail = (error: Error) => {
        Queue.failCauseUnsafe(queue, Cause.fail(error));
      };
      pipe.setEncoding("utf-8").on("data", accept).once("end", end).once("error", fail);
      return () => {
        pipe.off("data", accept).off("end", end).off("error", fail);
      };
    }),
  ).pipe(Stream.splitLines);
}

function expandHome(p: string): string {
  return p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p;
}

function tokenizeArgs(raw: string): string[] {
  return [...raw.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

export function codexBinary(settings: CodexSettings): string {
  return expandHome(settings.binaryPath.trim()) || "codex";
}

export class CodexAppServer {
  private child: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private pending = new Map<number, Deferred.Deferred<unknown, Error>>();

  private exited = false;
  version: string | null = null;
  onNotification: (message: Notification) => void = () => {};
  /** Approvals / user-input requests; must be answered or the turn blocks. */
  onServerRequest: (message: ServerRequest) => void = () => {};
  onExit: (code: number | null) => void = () => {};

  private constructor(child: ChildProcessWithoutNullStreams) {
    this.child = child;
    child.on("error", (error) => this.disconnected(null, error));
    child.stdin.on("error", (error) => {
      this.disconnected(null, error);
      if (!child.killed) child.kill();
    });
  }

  private disconnected(code: number | null, error = new Error("Codex app-server exited.")) {
    if (this.exited) return;
    this.exited = true;
    for (const waiting of this.pending.values()) Deferred.doneUnsafe(waiting, Effect.fail(error));
    this.pending.clear();
    this.onExit(code);
  }

  static start = Effect.fnUntraced(function* (settings: CodexSettings, cwd: string) {
    yield* ensureShellPath();
    const binary = codexBinary(settings);
    const env = { ...process.env };
    if (settings.homePath.trim()) env.CODEX_HOME = expandHome(settings.homePath.trim());
    const spawnFailure = (error: Error) =>
      new CodexSpawnError({
        message: `Could not start Codex CLI (\`${binary}\`): ${error.message}`,
      });
    const child = yield* Effect.acquireRelease(
      evaluate(() =>
        spawn(binary, ["app-server", ...tokenizeArgs(settings.launchArgs)], {
          cwd,
          env,
          stdio: ["pipe", "pipe", "pipe"],
        }),
      ).pipe(Effect.mapError(spawnFailure)),
      (child) =>
        Effect.sync(() => {
          if (!child.killed && child.exitCode == null) child.kill();
        }),
    );
    yield* attempt((signal) => once(child, "spawn", { signal })).pipe(
      Effect.mapError(spawnFailure),
    );
    const server = new CodexAppServer(child);
    const stdout = yield* lines(child.stdout).pipe(
      Stream.runForEach((line) => evaluate(() => server.dispatch(line))),
      Effect.catch((error) => Effect.sync(() => server.disconnected(null, error))),
      Effect.forkScoped({ startImmediately: true }),
    );
    // The process may exit before the stream has dispatched its last reply.
    child.once("exit", (code) => stdout.addObserver(() => server.disconnected(code)));
    yield* lines(child.stderr).pipe(
      Stream.runForEach((line) =>
        Effect.sync(() => {
          if (/\bERROR\b/.test(line))
            logger.info("agent", "codex stderr", { line: line.slice(0, 300) });
        }),
      ),
      Effect.ignore,
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* Effect.addFinalizer(() => Effect.sync(() => server.disconnected(null)));
    const init = yield* server.request(
      "initialize",
      {
        clientInfo: { name: "otter", title: "Otter", version: "1.0.0" },
        capabilities: { experimentalApi: true },
      },
      REQUEST_TIMEOUT_MS,
      readInitialized,
    );
    server.version = init.userAgent?.match(/\/([^\s]+)/)?.[1] ?? null;
    yield* evaluate(() => server.notify("initialized")).pipe(Effect.mapError(providerFailure));
    return server;
  });

  get alive(): boolean {
    return !this.exited;
  }

  request<T>(
    method: string,
    params: unknown,
    timeoutMs: number,
    decode: (value: unknown) => Effect.Effect<T, Error>,
  ): Effect.Effect<T, RequestFailure>;
  request(
    method: string,
    params?: unknown,
    timeoutMs?: number,
  ): Effect.Effect<unknown, RequestFailure>;
  request(
    method: string,
    params: unknown = {},
    timeoutMs = 0,
    decode?: (value: unknown) => Effect.Effect<unknown, Error>,
  ) {
    return Effect.suspend(() => {
      if (this.exited)
        return Effect.fail(new ProviderOffline({ message: "Codex app-server exited." }));
      const id = this.nextId++;
      const waiting = Deferred.makeUnsafe<unknown, Error>();
      this.pending.set(id, waiting);
      const reply = Deferred.await(waiting);
      const response =
        timeoutMs > 0
          ? reply.pipe(
              Effect.timeoutOrElse({
                duration: timeoutMs,
                orElse: () =>
                  Effect.fail(
                    new ProviderTimedOut({ message: `Timed out waiting for Codex (${method}).` }),
                  ),
              }),
            )
          : reply;
      return evaluate(() => this.write({ id, method, params })).pipe(
        Effect.andThen(response),
        Effect.ensuring(
          Effect.sync(() => {
            this.pending.delete(id);
          }),
        ),
        Effect.withSpan("Codex.request", { attributes: { method } }),
      );
    }).pipe(
      Effect.flatMap((value) => (decode ? decode(value) : Effect.succeed(value))),
      Effect.mapError(providerFailure),
    );
  }

  notify(method: string, params?: unknown): void {
    this.write(params === undefined ? { method } : { method, params });
  }

  respond(id: number | string, result: unknown): void {
    this.write({ id, result });
  }

  private write(message: unknown): void {
    if (!this.exited) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private dispatch(line: string): void {
    if (this.exited || !line.trim()) return;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      return;
    }
    const message = Option.getOrUndefined(readFrame(value));
    if (!message) return;
    if (message.method && message.id != null) {
      this.onServerRequest({
        id: message.id,
        method: message.method,
        params: message.params ?? {},
      });
    } else if (message.method) {
      this.onNotification({
        method: message.method,
        params: message.params ?? {},
      });
    } else if (typeof message.id === "number") {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      Deferred.doneUnsafe(
        pending,
        message.error
          ? Effect.fail(new Error(message.error.message ?? "Codex request failed."))
          : Effect.succeed(message.result),
      );
    }
  }
}

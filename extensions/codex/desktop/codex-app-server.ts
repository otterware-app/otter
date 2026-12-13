/**
 * `codex app-server` over stdio: newline-delimited JSON, JSON-RPC shaped but
 * without the "jsonrpc" field. `{id, method, params}` is a request (either
 * direction), `{method, params}` a notification, `{id, result|error}` a
 * response. Protocol types: `codex app-server generate-ts --out <dir>`.
 */

import { once } from "node:events";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { ensureShellPath, logger } from "@otter/otter-desktop/extension-kit";

import type { CodexSettings } from "./settings.ts";

import { REQUEST_TIMEOUT_MS } from "./timeouts.ts";

export type Notification = { method: string; params: Record<string, unknown> };
export type ServerRequest = Notification & { id: number | string };

export class CodexSpawnError extends Error {}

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
  private buffer = "";
  private exited = false;
  version: string | null = null;
  onNotification: (message: Notification) => void = () => {};
  /** Approvals / user-input requests; must be answered or the turn blocks. */
  onServerRequest: (message: ServerRequest) => void = () => {};
  onExit: (code: number | null) => void = () => {};

  private constructor(child: ChildProcessWithoutNullStreams) {
    this.child = child;
    child.stdout.setEncoding("utf-8");
    child.stdout.on("data", (chunk: string) => this.read(chunk));
    child.stderr.setEncoding("utf-8");
    child.stderr.on("data", (chunk: string) => {
      for (const line of chunk.split("\n")) {
        if (/\bERROR\b/.test(line))
          logger.info("agent", "codex stderr", {
            line: line.slice(0, 300),
          });
      }
    });
    child.once("exit", (code) => this.disconnected(code));
    child.on("error", (error) => this.disconnected(null, error));
    child.stdin.on("error", (error) => {
      this.disconnected(null, error);
      child.kill();
    });
  }

  private disconnected(code: number | null, error = new Error("Codex app-server exited.")) {
    if (this.exited) return;
    this.exited = true;
    for (const waiting of this.pending.values()) Deferred.doneUnsafe(waiting, Effect.fail(error));
    this.pending.clear();
    this.onExit(code);
  }

  static async start(
    settings: CodexSettings,
    cwd: string,
    signal?: AbortSignal,
  ): Promise<CodexAppServer> {
    await ensureShellPath();
    signal?.throwIfAborted();
    const binary = codexBinary(settings);
    const env = { ...process.env };
    if (settings.homePath.trim()) env.CODEX_HOME = expandHome(settings.homePath.trim());
    const child = spawn(binary, ["app-server", ...tokenizeArgs(settings.launchArgs)], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stop = () => child.kill();
    signal?.addEventListener("abort", stop, { once: true });
    try {
      try {
        await once(child, "spawn");
      } catch (error) {
        throw new CodexSpawnError(
          `Could not start Codex CLI (\`${binary}\`): ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      signal?.throwIfAborted();
      const server = new CodexAppServer(child);
      const init = await server.request<{ userAgent?: string }>(
        "initialize",
        {
          clientInfo: { name: "otter", title: "Otter", version: "1.0.0" },
          capabilities: { experimentalApi: true },
        },
        REQUEST_TIMEOUT_MS,
      );
      signal?.throwIfAborted();
      server.version = init.userAgent?.match(/\/([^\s]+)/)?.[1] ?? null;
      server.notify("initialized");
      return server;
    } catch (error) {
      child.kill();
      throw error;
    } finally {
      signal?.removeEventListener("abort", stop);
    }
  }

  get alive(): boolean {
    return !this.exited;
  }

  request<T>(method: string, params: unknown = {}, timeoutMs = 0): Promise<T> {
    if (this.exited) return Promise.reject(new Error("Codex app-server exited."));
    const id = this.nextId++;
    const waiting = Deferred.makeUnsafe<unknown, Error>();
    this.pending.set(id, waiting);
    const reply = Deferred.await(waiting);
    const response =
      timeoutMs > 0
        ? reply.pipe(
            Effect.timeoutOrElse({
              duration: timeoutMs,
              orElse: () => Effect.fail(new Error(`Timed out waiting for Codex (${method}).`)),
            }),
          )
        : reply;
    return Effect.runPromise(
      Effect.try(() => this.write({ id, method, params })).pipe(
        Effect.andThen(response),
        Effect.map((value) => value as T),
        Effect.ensuring(
          Effect.sync(() => {
            this.pending.delete(id);
          }),
        ),
        Effect.withSpan("Codex.request", { attributes: { method } }),
      ),
    );
  }

  notify(method: string, params?: unknown): void {
    this.write(params === undefined ? { method } : { method, params });
  }

  respond(id: number | string, result: unknown): void {
    this.write({ id, result });
  }

  kill(): void {
    if (this.exited) return;
    this.child.kill();
    this.disconnected(null);
  }

  private write(message: unknown): void {
    if (!this.exited) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private read(chunk: string): void {
    if (this.exited) return;
    this.buffer += chunk;
    for (;;) {
      const newline = this.buffer.indexOf("\n");
      if (newline === -1) break;
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.dispatch(line);
    }
  }

  private dispatch(line: string): void {
    let message: {
      id?: number | string;
      method?: string;
      params?: Record<string, unknown>;
      result?: unknown;
      error?: { message?: string };
    };
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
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

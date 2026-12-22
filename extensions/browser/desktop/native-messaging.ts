import * as Data from "effect/Data";
import * as S from "effect/Schema";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import { attempt, evaluate } from "@otter/shared/effects";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { endianness } from "node:os";
import * as path from "node:path";

const HOST_NAME = /^[a-z0-9_]+(?:\.[a-z0-9_]+)*$/;
const MAX_HOST_MESSAGE = 1024 * 1024;
const MAX_BROWSER_MESSAGE = 64 * 1024 * 1024;
const littleEndian = endianness() === "LE";

const hostManifest = S.Struct({
  name: S.String,
  path: S.String.check(S.makeFilter(path.isAbsolute)),
  type: S.Literal("stdio"),
  allowed_origins: S.Array(S.String),
});
const readManifest = S.decodeUnknownEffect(S.fromJsonString(hostManifest));

class ManifestMissing extends Data.TaggedError("ManifestMissing") {}
export const findNativeHost = Effect.fnUntraced(function* (
  directories: readonly string[],
  name: string,
  extensionId: string,
) {
  if (!HOST_NAME.test(name))
    return yield* Effect.fail(new Error("Invalid native messaging host name specified."));
  for (const directory of directories) {
    const source = yield* attempt((signal) =>
      readFile(path.join(directory, `${name}.json`), { encoding: "utf8", signal }),
    ).pipe(
      Effect.mapError((error): ManifestMissing | Error =>
        "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")
          ? new ManifestMissing()
          : new Error("Couldn't read the native messaging host manifest.", { cause: error }),
      ),
      Effect.catchTag("ManifestMissing", () => Effect.succeed(null)),
    );
    if (source === null) continue;
    const manifest = yield* readManifest(source).pipe(
      Effect.mapError(() => new Error("Invalid native messaging host manifest.")),
    );
    if (manifest.name !== name)
      return yield* Effect.fail(new Error("Invalid native messaging host manifest."));
    if (!manifest.allowed_origins.includes(`chrome-extension://${extensionId}/`)) {
      return yield* Effect.fail(new Error("Access to the native messaging host is forbidden."));
    }
    return manifest;
  }
  return yield* Effect.fail(new Error("Specified native messaging host not found."));
});

export type NativePort = {
  postMessage(message: unknown): void;
  disconnect(): void;
};

/** Chrome's length-prefixed JSON protocol, without a shell or access to message contents in logs. */
export const connectNativeHost = Effect.fnUntraced(function* (
  directories: readonly string[],
  name: string,
  extensionId: string,
  onMessage: (message: unknown) => void,
  onDisconnect: (error?: string) => void,
  stopped?: Deferred.Deferred<never, Error>,
): Effect.fn.Return<NativePort, Error> {
  const discovery = findNativeHost(directories, name, extensionId);
  const manifest = yield* stopped
    ? Effect.raceFirst(Deferred.await(stopped), discovery)
    : discovery;
  if (stopped && Deferred.isDoneUnsafe(stopped)) return yield* Deferred.await(stopped);
  const scope = yield* Scope.make();
  const child = yield* Effect.acquireRelease(
    evaluate(() =>
      spawn(manifest.path, [`chrome-extension://${extensionId}/`], {
        cwd: path.dirname(manifest.path),
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      }),
    ),
    (process) =>
      Effect.sync(() => {
        process.stdin.destroy();
        process.kill();
      }),
  ).pipe(Scope.provide(scope));
  let closed = false;
  let pending = Buffer.alloc(0);
  const finish = (error?: string) => {
    if (closed) return;
    closed = true;
    Effect.runSync(Scope.close(scope, Exit.void));
    onDisconnect(error);
  };
  // Host diagnostics can contain private data. Drain them without logging them.
  child.stderr.resume();
  child.on("error", () => finish("Failed to start native messaging host."));
  child.stdin.on("error", () => finish("Error when communicating with the native messaging host."));
  child.stdout.on("error", () =>
    finish("Error when communicating with the native messaging host."),
  );
  child.stdout.on("data", (chunk: Buffer) => {
    if (closed) return;
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 4) {
      const length = littleEndian ? pending.readUInt32LE(0) : pending.readUInt32BE(0);
      if (length === 0 || length > MAX_HOST_MESSAGE) {
        finish("Invalid native messaging message size.");
        return;
      }
      if (pending.length < length + 4) return;
      let message: unknown;
      try {
        const json = new TextDecoder("utf-8", { fatal: true }).decode(
          pending.subarray(4, length + 4),
        );
        message = JSON.parse(json);
      } catch {
        finish("Invalid JSON from the native messaging host.");
        return;
      }
      pending = pending.subarray(length + 4);
      onMessage(message);
      if (closed) return;
    }
  });
  child.stdout.on("end", () =>
    finish(pending.length ? "Incomplete native messaging message." : "Native host has exited."),
  );
  child.on("close", () => finish("Native host has exited."));
  return {
    postMessage(message) {
      if (closed) throw new Error("Attempting to use a disconnected port object.");
      const json = JSON.stringify(message);
      if (json === undefined) throw new Error("Native messages must be JSON serializable.");
      const body = Buffer.from(json, "utf8");
      if (body.length > MAX_BROWSER_MESSAGE)
        throw new Error("Native messaging message is too large.");
      const header = Buffer.alloc(4);
      if (littleEndian) header.writeUInt32LE(body.length);
      else header.writeUInt32BE(body.length);
      child.stdin.write(Buffer.concat([header, body]));
    },
    disconnect: () => finish(),
  };
});

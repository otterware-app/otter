import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { basename, posix, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { Writable } from "node:stream";
import { lookup } from "mime-types";
import type { ArtifactFile } from "@otter/contracts/drive";

export interface LocalArtifactFile extends ArtifactFile {
  absolutePath: string;
}

const hashFile = Effect.fnUntraced(function* (path: string) {
  const hash = createHash("sha256");
  yield* attempt((signal) =>
    pipeline(
      createReadStream(path),
      new Writable({
        write(chunk: Buffer, _encoding, callback) {
          hash.update(chunk);
          callback();
        },
      }),
      { signal },
    ),
  );
  return hash.digest("hex");
});

const walk = Effect.fnUntraced(function* (directory: string): Effect.fn.Return<string[], Error> {
  const output: string[] = [];
  for (const entry of yield* attempt(() => readdir(directory, { withFileTypes: true }))) {
    if ([".DS_Store", ".otterdrive.json", ".otterware.json"].includes(entry.name)) continue;
    const absolutePath = resolve(directory, entry.name);
    if (entry.isSymbolicLink()) {
      return yield* Effect.fail(new Error(`Symbolic links are not supported: ${absolutePath}`));
    }
    if (entry.isDirectory()) output.push(...(yield* walk(absolutePath)));
    else if (entry.isFile()) output.push(absolutePath);
  }
  return output;
});

export const discoverFiles = Effect.fnUntraced(function* (
  source: string,
): Effect.fn.Return<LocalArtifactFile[], Error> {
  const absoluteSource = resolve(source);
  const sourceStat = yield* attempt(() => lstat(absoluteSource));
  const root = sourceStat.isDirectory() ? absoluteSource : resolve(absoluteSource, "..");
  const paths = sourceStat.isDirectory() ? yield* walk(root) : [absoluteSource];

  return yield* Effect.forEach(
    paths.sort(),
    (absolutePath) =>
      Effect.gen(function* () {
        const stat = yield* attempt(() => lstat(absolutePath));
        if (stat.isSymbolicLink())
          return yield* Effect.fail(new Error(`Symbolic links are not supported: ${absolutePath}`));
        if (!stat.isFile())
          return yield* Effect.fail(new Error(`Expected a regular file: ${absolutePath}`));
        const path = sourceStat.isDirectory()
          ? relative(root, absolutePath).split(sep).join(posix.sep)
          : basename(absolutePath);
        return {
          absolutePath,
          path,
          contentType: lookup(path) || "application/octet-stream",
          size: stat.size,
          sha256: yield* hashFile(absolutePath),
        };
      }),
    { concurrency: 4 },
  );
});

export function resolveEntryPath(files: LocalArtifactFile[], requested?: string): string {
  if (requested) {
    if (!files.some((file) => file.path === requested)) {
      throw new Error(`Entry file does not exist in source: ${requested}`);
    }
    return requested;
  }
  if (files.some((file) => file.path === "index.html")) return "index.html";
  if (files.length === 1 && files[0]) return files[0].path;
  throw new Error("No index.html found; provide --entry <path>");
}

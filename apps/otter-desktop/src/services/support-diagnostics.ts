import * as Effect from "effect/Effect";
import { attempt, evaluate } from "@otter/shared/effects";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { summarizeSupportLog, type SupportError } from "@otter/shared/support";
import { appInfo } from "../backend-protocol.ts";
import { backendOS } from "../os/backend.ts";

/** Bounded tail read; the raw log never leaves this process. */
export function desktopSupportDiagnostics(): Promise<{
  environment: string;
  errors?: SupportError[];
}> {
  const environment = `${backendOS.environment()}; Electron ${process.versions.electron ?? "unknown"}`;
  const read = Effect.scoped(
    Effect.gen(function* () {
      const file = yield* Effect.acquireRelease(
        attempt(() => fs.open(path.join(appInfo().stateDir, "logs", "main.log"), "r")),
        (file) => Effect.promise(() => file.close()),
      );
      const { size } = yield* attempt(() => file.stat());
      const start = Math.max(0, size - 128 * 1024);
      const bytes = Buffer.alloc(size - start);
      const read = yield* attempt(() => file.read(bytes, 0, bytes.length, start));
      const text = bytes.subarray(0, read.bytesRead).toString("utf-8");
      return yield* evaluate(() =>
        summarizeSupportLog(start > 0 ? text.slice(text.indexOf("\n") + 1) : text),
      );
    }),
  );
  return Effect.runPromise(
    read.pipe(
      Effect.catchCause(() => Effect.succeed(undefined)),
      Effect.map((errors) => ({ environment, errors })),
    ),
  );
}

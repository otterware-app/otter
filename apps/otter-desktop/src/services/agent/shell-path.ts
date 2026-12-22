import * as Effect from "effect/Effect";
// Desktop launchers omit CLI install paths; read PATH from the user's login shell.

import { spawn } from "node:child_process";
import { logger } from "../../logger.ts";

const MARKER = "__OTTER_PATH__";

let fixed: Effect.Effect<void> | undefined;

const loginShellPath = Effect.callback<string | null>((resume) => {
  const shell = process.env.SHELL || "/bin/zsh";
  const child = spawn(shell, ["-ilc", `printf '${MARKER}%s${MARKER}' "$PATH"`], {
    // Its own session, without a terminal: an interactive shell takes over
    // the terminal the app was started from (`otter-mail &` on Linux),
    // which would stop the app.
    detached: true,
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 5_000,
  });
  let stdout = "";
  child.stdout.on("data", (chunk: Buffer) => {
    if (stdout.length < 1024 * 1024) stdout += chunk.toString();
  });
  const done = (error?: Error) => {
    const match = stdout.match(new RegExp(`${MARKER}(.*?)${MARKER}`));
    if (error && !match) logger.info("agent", "login shell PATH failed", { error: String(error) });
    resume(Effect.succeed(match?.[1] ?? null));
  };
  child.once("error", done);
  child.once("close", (code) => done(code === 0 ? undefined : new Error(`exit ${code}`)));
  return Effect.sync(() => child.kill());
});

export function ensureShellPath(): Promise<void> {
  return Effect.runPromise(
    (fixed ??= Effect.runSync(
      Effect.cached(
        loginShellPath.pipe(
          Effect.map((shellPath) => {
            if (!shellPath) return;
            const merged = [...shellPath.split(":"), ...(process.env.PATH ?? "").split(":")].filter(
              (entry, i, all) => entry && all.indexOf(entry) === i,
            );
            process.env.PATH = merged.join(":");
          }),
        ),
      ),
    )),
  );
}

import * as Effect from "effect/Effect";
import { attempt, evaluate } from "./effects.ts";
import { backendCache } from "./cache.ts";
import { serialBy } from "./serial.ts";
import { utf8Decode } from "@otter/shared/bytes";
import { platform } from "./platform.ts";

/** The parsed file, or null when it doesn't exist or isn't JSON. */
export const readJsonEffect = Effect.fnUntraced(
  function* <T = unknown>(name: string) {
    const bytes = yield* attempt(() => platform().files.read(name));
    return bytes ? yield* evaluate<T>(() => JSON.parse(utf8Decode(bytes))) : null;
  },
  Effect.catch(() => Effect.succeed(null)),
);
export const readJson = <T>(name: string) => Effect.runPromise(readJsonEffect<T>(name));
const writes = backendCache(() => serialBy<string>());

export const writeJsonEffect = Effect.fnUntraced(function* (name: string, value: unknown) {
  const text = yield* evaluate(() => JSON.stringify(value, null, 2));
  const files = platform().files;
  yield* writes()(
    name,
    attempt(() => files.write(name, text)),
  );
});
export const writeJson = (name: string, value: unknown) =>
  Effect.runPromise(writeJsonEffect(name, value));

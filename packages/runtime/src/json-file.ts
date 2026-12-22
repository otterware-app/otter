import * as Effect from "effect/Effect";
import { attempt, evaluate } from "./effects.ts";
import { backendCache } from "./cache.ts";
import { serialBy } from "./serial.ts";
import { utf8Decode } from "@otter/shared/bytes";
import { platform } from "./platform.ts";

/** The parsed file, or null when it doesn't exist or isn't JSON. */
export const readJson = Effect.fnUntraced(
  function* <T = unknown>(name: string) {
    const bytes = yield* attempt(() => platform().files.read(name));
    return bytes ? yield* evaluate<T>(() => JSON.parse(utf8Decode(bytes))) : null;
  },
  Effect.catch(() => Effect.succeed(null)),
);

const writes = backendCache(() => serialBy<string>());

export const writeJson = Effect.fnUntraced(function* (name: string, value: unknown) {
  const text = yield* evaluate(() => JSON.stringify(value, null, 2));
  const files = platform().files;
  yield* writes()(
    name,
    attempt(() => files.write(name, text)),
  );
});

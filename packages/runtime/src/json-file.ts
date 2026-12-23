import { Files } from "./services.ts";
import * as Effect from "effect/Effect";
import { evaluate } from "./effects.ts";
import { backendState } from "./scope.ts";
import { serialBy } from "./serial.ts";
import { utf8Decode } from "@otter/shared/bytes";

/** The parsed file, or null when it doesn't exist or isn't JSON. */
export const readJson = Effect.fnUntraced(
  function* <T = unknown>(name: string) {
    const bytes = yield* (yield* Files).read(name);
    return bytes ? yield* evaluate<T>(() => JSON.parse(utf8Decode(bytes))) : null;
  },
  Effect.catch(() => Effect.succeed(null)),
);

const writes = backendState(() => serialBy<string>());

export const writeJson = Effect.fnUntraced(function* (name: string, value: unknown) {
  const text = yield* evaluate(() => JSON.stringify(value, null, 2));
  const files = yield* Files;
  yield* (yield* writes)(name, files.write(name, text));
});

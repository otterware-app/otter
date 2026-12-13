import * as Effect from "effect/Effect";
import { attempt } from "./effects.ts";
import { backendCache } from "./cache.ts";
import { serialBy } from "./serial.ts";
import { utf8Decode } from "@otter/shared/bytes";
import { platform } from "./platform.ts";

/** The parsed file, or null when it doesn't exist or isn't JSON. */
export async function readJson<T>(name: string): Promise<T | null> {
  try {
    const bytes = await platform().files.read(name);
    return bytes ? (JSON.parse(utf8Decode(bytes)) as T) : null;
  } catch {
    return null;
  }
}

const writes = backendCache(() => serialBy<string>());

export async function writeJson(name: string, value: unknown): Promise<void> {
  const text = JSON.stringify(value, null, 2);
  const files = platform().files;
  return Effect.runPromise(
    writes()(
      name,
      attempt(() => files.write(name, text)),
    ),
  );
}

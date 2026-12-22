import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { attempt, evaluate } from "../effects.ts";
import * as Effect from "effect/Effect";
import type { KeybindingRule, KeybindingsFile } from "@otter/contracts/operations";
export type { KeybindingRule, KeybindingsFile } from "@otter/contracts/operations";
import { captureBackend } from "../cache.ts";
import { utf8Decode } from "@otter/shared/bytes";
import { logger } from "../logger.ts";
import { platform } from "../platform.ts";

export const KEYBINDINGS_FILE = "keybindings.json";

const MAX_RULES = 256;

const rule = S.Struct({
  key: S.Trim.check(S.isMaxLength(64)),
  command: S.Trim.check(S.isBetweenLength(1, 128)),
});
const readRule = S.decodeUnknownOption(rule);

function asRule(value: unknown): KeybindingRule | null {
  return Option.getOrUndefined(readRule(value)) ?? null;
}

export const readKeybindings = Effect.fnUntraced(function* (): Effect.fn.Return<
  KeybindingsFile,
  Error
> {
  const bytes = yield* attempt(() => platform().files.read(KEYBINDINGS_FILE)).pipe(
    Effect.catch(() => Effect.succeed(null)),
  );
  if (!bytes) return { rules: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8Decode(bytes));
  } catch {
    return { rules: [] };
  }
  if (!Array.isArray(parsed)) return { rules: [] };
  const rules = parsed
    .slice(0, MAX_RULES)
    .map(asRule)
    .filter((r): r is KeybindingRule => r !== null);
  return { rules };
});

export function cleanKeybindings(rules: unknown): KeybindingRule[] {
  if (!Array.isArray(rules)) throw new Error("rules must be an array");
  return rules
    .map(asRule)
    .filter((r): r is KeybindingRule => r !== null)
    .slice(-MAX_RULES);
}

export const writeKeybindings = Effect.fnUntraced(function* (
  rules: unknown,
  assertActive: () => void,
): Effect.fn.Return<KeybindingsFile, Error> {
  const clean = yield* evaluate(() => cleanKeybindings(rules));
  const host = captureBackend();
  const { files } = platform();
  const previous = yield* attempt(() => files.read(KEYBINDINGS_FILE));
  yield* evaluate(() => assertActive());
  yield* attempt(() => files.write(KEYBINDINGS_FILE, JSON.stringify(clean, null, 2) + "\n"));
  const result = yield* Effect.result(evaluate(assertActive));
  if (result._tag === "Failure") {
    const error = result.failure;
    if (host()) {
      if (previous) yield* attempt(() => files.write(KEYBINDINGS_FILE, previous));
      else yield* attempt(() => files.remove(KEYBINDINGS_FILE));
    }
    return yield* Effect.fail(error);
  }
  logger.info("keybindings", `wrote ${clean.length} rules`);
  return { rules: clean };
});

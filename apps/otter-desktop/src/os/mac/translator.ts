import * as SchemaIssue from "effect/SchemaIssue";
import * as G from "effect/SchemaGetter";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "path";

import type { Translator } from "@otter/core";

import { appInfo } from "../../backend-protocol.ts";

const detection = S.Struct({
  language: S.NullOr(S.String).pipe(
    S.withDecodingDefault(Effect.succeed(null)),
    S.catchDecoding(() => Effect.succeed(Option.some(null))),
  ),
  confidence: S.Finite.pipe(
    S.withDecodingDefault(Effect.succeed(0)),
    S.catchDecoding(() => Effect.succeed(Option.some(0))),
  ),
}).pipe(S.catchDecoding(() => Effect.succeed(Option.some({ language: null, confidence: 0 }))));
const translatedText = S.Unknown.pipe(
  S.decodeTo(S.String, {
    decode: G.transformEffect((value) =>
      Effect.try({
        try: () => String(value),
        catch: () => new SchemaIssue.InvalidValue({ message: "Invalid translation text" }),
      }),
    ),
    encode: G.passthroughSubtype(),
  }),
);
const translation = S.Struct({
  status: S.Literals(["ok", "notInstalled", "unsupported", "unavailable"]).pipe(
    S.withDecodingDefault(Effect.succeed("unsupported" as const)),
    S.catchDecoding(() => Effect.succeed(Option.some("unsupported" as const))),
  ),
  texts: S.mutable(S.Array(translatedText)).pipe(
    S.withDecodingDefault(Effect.succeed([])),
    S.catchDecoding(() => Effect.succeed(Option.some([]))),
  ),
}).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some({ status: "unsupported" as const, texts: [] }))),
);
const detectLanguage = S.decodeUnknownEffect(detection);
const readTranslation = S.decodeUnknownEffect(translation);
const HELPER_TIMEOUT_MS = 60_000;

function helperPath(): string {
  const { packaged, resourcesPath } = appInfo();
  if (packaged) return path.join(resourcesPath, "bin", "translator");
  const packageDir = path.resolve(__dirname, "..", "..", "..", "native", "translator", ".build");
  const candidates = [
    path.join(packageDir, "release", "translator"),
    path.join(packageDir, "apple", "Products", "Release", "translator"),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]!;
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

// JSON.stringify escapes a lone surrogate (an emoji cut in half by a slice) as \uD83D, which
// Foundation's JSONDecoder rejects, so they become U+FFFD first.
export function helperInput(request: unknown): string {
  return JSON.stringify(request, (_key, value: unknown) =>
    typeof value === "string" ? value.replace(LONE_SURROGATE, "\uFFFD") : value,
  );
}

function runHelper(command: "detect" | "translate", request: unknown) {
  return Effect.callback<unknown, Error>((resume) => {
    const child = execFile(
      helperPath(),
      [command],
      { timeout: HELPER_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const detail = stderr.trim() || error.message;
          resume(Effect.fail(new Error(`The translator failed: ${detail}`)));
          return;
        }
        try {
          resume(Effect.succeed(JSON.parse(stdout)));
        } catch {
          resume(Effect.fail(new Error("The translator returned malformed output.")));
        }
      },
    );
    child.stdin?.end(helperInput(request));
    return Effect.sync(() => child.kill());
  });
}

export const appleTranslator: Translator = {
  detect: (text) =>
    Effect.runPromise(runHelper("detect", { text }).pipe(Effect.flatMap(detectLanguage))),
  translate: (texts, source, target) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const startedAt = Date.now();
        const raw = yield* runHelper("translate", { texts, source, target });
        const result = yield* readTranslation(raw);
        const { status } = result;
        console.log("[translator:translate]", {
          source,
          target,
          segments: texts.length,
          status,
          ms: Date.now() - startedAt,
        });
        return result;
      }),
    ),
};

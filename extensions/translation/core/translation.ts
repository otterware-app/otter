import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { attempt, evaluate } from "@otter/runtime/effects";
import { backendCache } from "@otter/runtime/cache";
import { sha256Hex } from "@otter/shared/bytes";
import {
  interactionsFor,
  platform,
  type LanguageDetection,
  type TranslationResult,
} from "@otter/runtime/platform";

const readTexts = S.decodeUnknownSync(S.fromJsonString(S.mutable(S.Array(S.String))));
const MAX_DETECTIONS = 500;
const cache = backendCache(() => new Map<string, LanguageDetection>());

function translator(origin?: number) {
  const available = interactionsFor(origin).translator;
  if (!available) throw new Error("Translation isn't available here.");
  return available;
}

export const detectLanguage = Effect.fnUntraced(function* (text: string, origin?: number) {
  const detections = cache();
  const key = yield* sha256Hex(text);
  const cached = detections.get(key);
  if (cached) return cached;
  const result = yield* attempt(() => translator(origin).detect(text));
  if (detections.size >= MAX_DETECTIONS) {
    const oldest = detections.keys().next().value;
    if (oldest !== undefined) detections.delete(oldest);
  }
  detections.set(key, result);
  return result;
});

export const translateSegments = Effect.fnUntraced(function* (
  segments: string[],
  source: string,
  target: string,
  origin?: number,
): Effect.fn.Return<TranslationResult, Error> {
  const hash = yield* sha256Hex(JSON.stringify([source, target, segments]));
  const cacheFile = `translation-cache/${hash}.json`;
  const files = platform().files;
  const texts = yield* attempt(() => files.read(cacheFile)).pipe(
    Effect.flatMap((bytes) =>
      evaluate(() => (bytes ? readTexts(new TextDecoder().decode(bytes)) : null)),
    ),
    Effect.orElseSucceed(() => null),
  );
  if (texts?.length === segments.length) return { status: "ok", texts };
  const result = yield* attempt(() => translator(origin).translate(segments, source, target));
  if (result.status !== "ok") return { status: result.status, texts: [] };
  if (result.texts.length !== segments.length) {
    return yield* Effect.fail(new Error("The translator returned an incomplete result."));
  }
  // Best-effort: a cache failure must never break translation.
  yield* attempt(() => files.write(cacheFile, JSON.stringify(result.texts))).pipe(Effect.ignore);
  return result;
});

import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { Translation } from "@otter/runtime/interactions";
import { Files } from "@otter/runtime/services";
import { backendState } from "@otter/runtime/scope";
import { sha256Hex } from "@otter/shared/bytes";
import { type LanguageDetection, type TranslationResult } from "@otter/runtime/platform";

const readTexts = S.decodeUnknownEffect(S.fromJsonString(S.mutable(S.Array(S.String))));
const MAX_DETECTIONS = 500;
const cache = backendState(() => new Map<string, LanguageDetection>());

export const detectLanguage = Effect.fnUntraced(function* (text: string, origin?: number) {
  const detections = yield* cache;
  const key = yield* sha256Hex(text);
  const cached = detections.get(key);
  if (cached) return cached;
  const translator = yield* Translation(origin);
  const result = yield* translator.detect(text);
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
  const files = yield* Files;
  const texts = yield* files.read(cacheFile).pipe(
    Effect.flatMap((bytes) =>
      bytes ? readTexts(new TextDecoder().decode(bytes)) : Effect.succeed(null),
    ),
    Effect.orElseSucceed(() => null),
  );
  if (texts?.length === segments.length) return { status: "ok", texts };
  const translator = yield* Translation(origin);
  const result = yield* translator.translate(segments, source, target);
  if (result.status !== "ok") return { status: result.status, texts: [] };
  if (result.texts.length !== segments.length) {
    return yield* Effect.fail(new Error("The translator returned an incomplete result."));
  }
  // Best-effort: a cache failure must never break translation.
  yield* Effect.ignore(files.write(cacheFile, JSON.stringify(result.texts)));
  return result;
});

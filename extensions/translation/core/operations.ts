import * as Effect from "effect/Effect";
import { attempt } from "@otter/runtime/effects";
import { broadcast } from "@otter/runtime/events";
import {
  getSettings,
  type AppSettings,
  updateSettings,
} from "@otter/runtime/preferences/settings-store";
import type { ExtensionOperations } from "@otter/runtime/extensions";
import type { TranslationCalls } from "../shared/operations.ts";
import { detectLanguage, translateSegments } from "./translation.ts";

const str = (v: unknown) => (typeof v === "string" ? v : "");
const LANGUAGE_CODE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

async function translationSettings() {
  const { readLanguages, autoTranslate } = await getSettings();
  return { readLanguages, autoTranslate };
}

export const operations = {
  "translation:getSettings": () => attempt(() => translationSettings()),
  "translation:setSettings": (p) =>
    Effect.gen(function* () {
      const patch: Partial<AppSettings> = {};
      if (p?.readLanguages !== undefined) {
        const list = p.readLanguages;
        if (
          !Array.isArray(list) ||
          !list.every((c) => typeof c === "string" && LANGUAGE_CODE.test(c))
        )
          return yield* Effect.fail(
            new Error('Invalid parameter: "readLanguages" must be a list of language codes.'),
          );
        patch.readLanguages = [...new Set(list as string[])];
      }
      if (p?.autoTranslate !== undefined) {
        if (typeof p.autoTranslate !== "boolean")
          return yield* Effect.fail(
            new Error('Invalid parameter: "autoTranslate" must be a boolean.'),
          );
        patch.autoTranslate = p.autoTranslate;
      }
      yield* attempt(() => updateSettings(patch));
      const settings = yield* attempt(translationSettings);
      broadcast("translation:settingsChanged", settings);
      return settings;
    }),
  "translation:detect": (params, origin) => {
    const text = str(params?.text);
    if (!text.trim()) return Effect.succeed({ language: null, confidence: 0 });
    return attempt(() => detectLanguage(text.slice(0, 4000), origin));
  },
  "translation:translate": (p, origin) =>
    attempt(() => {
      const segments = p?.segments;
      const source = str(p?.source);
      const target = str(p?.target);
      if (
        !Array.isArray(segments) ||
        !segments.every((s) => typeof s === "string") ||
        !LANGUAGE_CODE.test(source) ||
        !LANGUAGE_CODE.test(target)
      )
        throw new Error("segments, source and target are required.");
      return translateSegments(segments as string[], source, target, origin);
    }),
} satisfies ExtensionOperations<TranslationCalls>;

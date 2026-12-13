import { clientFor } from "@otter/client/bridge";
import { track } from "@otter/client/usage";

import type { TranslationCalls, TranslationSettings } from "../shared/operations.ts";
export type { TranslationSettings, TranslationStatus } from "../shared/operations.ts";

const ipc = clientFor<TranslationCalls>();

export const translationApi = {
  getTranslationSettings: () => ipc("translation:getSettings"),

  setTranslationSettings: (params: Partial<TranslationSettings>) =>
    ipc("translation:setSettings", params),

  detectLanguage: (text: string) => ipc("translation:detect", { text }),

  translate: (params: { segments: string[]; source: string; target: string }) => {
    track("plugin_used", { plugin: "translation", action: "translate" });
    return ipc("translation:translate", params);
  },
};

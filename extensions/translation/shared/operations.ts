export type TranslationSettings = {
  readLanguages: string[];
  autoTranslate: boolean;
};

export type TranslationStatus =
  | "ok"
  | "notInstalled"
  | "needsDownload"
  | "unsupported"
  | "unavailable";

export interface TranslationCalls {
  "translation:getSettings"(): TranslationSettings;
  "translation:setSettings"(params: Partial<TranslationSettings>): TranslationSettings;
  "translation:detect"(params: { text: string }): { language: string | null; confidence: number };
  "translation:translate"(params: { segments: string[]; source: string; target: string }): {
    status: TranslationStatus;
    texts: string[];
  };
}

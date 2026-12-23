import type { Calls } from "@otter/contracts/rpc/schema";
import type { Translation } from "@otter/contracts/rpc/services";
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

export type TranslationCalls = Calls<typeof Translation>;

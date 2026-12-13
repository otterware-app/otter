import { useSyncExternalStore } from "react";
import { moduleResolution, subscribeModulePreferences } from "@otter/client/modules";
import { resolveExtensionEnabled } from "@otter/contracts/modules";
import { useSuggestContacts as useMailContacts } from "@otter/extension-mail/client/compose";
import { manifest as mail } from "@otter/extension-mail/manifest";

export function useSuggestContacts(query: string, enabled = true) {
  const available = useSyncExternalStore(subscribeModulePreferences, () =>
    resolveExtensionEnabled(mail, moduleResolution()),
  );
  return useMailContacts(available ? query : "", available && enabled);
}

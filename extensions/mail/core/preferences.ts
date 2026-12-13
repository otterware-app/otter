import { onUiPreferencesChanged } from "@otter/runtime/preferences/preferences";
import { followAliasMailApart } from "./accounts/alias-mailboxes.ts";
import { followMailboxArrangement } from "./sync/mail-sync.ts";

export function followMailPreferences() {
  return onUiPreferencesChanged((ui) => {
    followMailboxArrangement(ui["mail:mailboxes"]);
    followAliasMailApart(ui["mail:alias-mail-apart"]);
  });
}

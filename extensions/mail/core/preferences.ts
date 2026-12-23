import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import { subscribe, supervised } from "@otter/runtime/background";
import { onUiPreferencesChanged } from "@otter/runtime/preferences/preferences";
import { followAliasMailApart } from "./accounts/alias-mailboxes.ts";
import { followMailboxArrangement } from "./sync/mail-sync.ts";

export const followMailPreferences = Effect.gen(function* () {
  const run = yield* FiberSet.makeRuntime();
  yield* subscribe(() =>
    onUiPreferencesChanged((ui) => {
      run(supervised("Mail.preferences", followMailboxArrangement(ui["mail:mailboxes"])));
      followAliasMailApart(ui["mail:alias-mail-apart"]);
    }),
  );
});

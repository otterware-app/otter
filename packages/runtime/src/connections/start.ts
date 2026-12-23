import * as Effect from "effect/Effect";
import { subscribe } from "../background.ts";
import { Google, Microsoft } from "../services.ts";
import { runs } from "../modules.ts";
import { accountProvider } from "./account-providers.ts";
import { listAccounts } from "./account-store.ts";
import { loadImapPasswords } from "./imap-passwords.ts";
import { registerConnectionProvider } from "./registry.ts";
import { closeMailboxes } from "./session.ts";

export const openConnections = Effect.gen(function* () {
  if (!runs("mail") && !runs("calendar")) return;
  const google = yield* Google;
  const microsoft = yield* Microsoft;
  yield* Effect.addFinalizer(() => closeMailboxes);
  yield* Effect.uninterruptible(google.load());
  yield* Effect.uninterruptible(
    Effect.all(
      [
        microsoft ? microsoft.load() : Effect.void,
        runs("mail") ? loadImapPasswords() : listAccounts(),
      ],
      { concurrency: 2, discard: true },
    ),
  );
  yield* subscribe(() => registerConnectionProvider(accountProvider("google")));
  if (microsoft) yield* subscribe(() => registerConnectionProvider(accountProvider("microsoft")));
  if (runs("mail")) yield* subscribe(() => registerConnectionProvider(accountProvider("imap")));
});

import * as Effect from "effect/Effect";
import { subscribe } from "../background.ts";
import { attempt } from "../effects.ts";
import { Host } from "../host.ts";
import { runs } from "../modules.ts";
import { accountProvider } from "./account-providers.ts";
import { listAccountsEffect } from "./account-store.ts";
import { loadImapPasswordsEffect } from "./imap-passwords.ts";
import { registerConnectionProvider } from "./registry.ts";
import { closeMailboxesEffect } from "./session.ts";

export const openConnections = Effect.gen(function* () {
  if (!runs("mail") && !runs("calendar")) return;
  const { google, microsoft } = yield* Host;
  yield* Effect.addFinalizer(() => closeMailboxesEffect);
  yield* Effect.uninterruptible(attempt(() => google.load()));
  yield* Effect.uninterruptible(
    Effect.all(
      [
        microsoft ? attempt(() => microsoft.load()) : Effect.void,
        runs("mail") ? loadImapPasswordsEffect() : listAccountsEffect(),
      ],
      { concurrency: 2, discard: true },
    ),
  );
  yield* subscribe(() => registerConnectionProvider(accountProvider("google")));
  if (microsoft) yield* subscribe(() => registerConnectionProvider(accountProvider("microsoft")));
  if (runs("mail")) yield* subscribe(() => registerConnectionProvider(accountProvider("imap")));
});

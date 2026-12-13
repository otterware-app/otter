import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import { Host } from "../runtime/host.ts";
import { runs } from "../runtime/modules.ts";
import { loadImapPasswords } from "./accounts/imap-passwords.ts";
import { mail } from "./operations/mail.ts";
import { closeImapConnections } from "./providers/imap/connection.ts";
import { forgetDeletions } from "./storage/deletions.ts";
import { forgetPendingLabels } from "./storage/pending-label-writes.ts";
import { stopPaging } from "./sync/live-paging.ts";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import { getUiPreferences } from "../preferences/preferences.ts";
import { getSettings, onSettingsChanged } from "../preferences/settings-store.ts";
import { periodic, subscribe, supervised, onShutdown } from "../runtime/background.ts";
import { attempt } from "../runtime/effects.ts";
import { followAliasMailApart } from "./accounts/alias-mailboxes.ts";
import { refreshProfiles } from "./accounts/google-profile.ts";
import { refreshSignatures } from "./accounts/signatures.ts";
import { pruneAttachmentCache } from "./storage/attachment-cache.ts";
import { startMailSchedule } from "./sync/mail-schedule.ts";
import { followMailboxArrangement, syncAllAccounts, openMailSync } from "./sync/mail-sync.ts";

const autoSync = Effect.gen(function* () {
  const replace = yield* FiberHandle.makeRuntime<never>();
  const sync = attempt(() => syncAllAccounts({ force: true, trigger: "timer" }));
  const configure = (seconds: number) => {
    const ms = seconds * 1000;
    replace(ms > 0 ? periodic("Mail.autoSync", ms, sync).pipe(Effect.delay(ms)) : Effect.void);
  };
  const settings = yield* attempt(getSettings);
  configure(settings.syncIntervalSeconds);
  yield* subscribe(() =>
    onSettingsChanged((next, patch) => {
      if (patch.syncIntervalSeconds !== undefined) configure(next.syncIntervalSeconds);
    }),
  );
});

const startMail = Effect.gen(function* () {
  const ui = yield* attempt(() => getUiPreferences());
  followMailboxArrangement(ui["mail:mailboxes"]);
  followAliasMailApart(ui["mail:alias-mail-apart"]);
  yield* autoSync;
  yield* startMailSchedule;
  yield* Effect.forkScoped(
    supervised(
      "Mail.sync",
      attempt(() => syncAllAccounts({ force: true })),
    ),
  );
  yield* Effect.forkScoped(
    supervised(
      "Mail.prune",
      attempt(() => pruneAttachmentCache()),
    ),
  );
  yield* Effect.forkScoped(
    supervised(
      "Mail.signatures",
      attempt(() => refreshSignatures()),
    ),
  );
  yield* Effect.forkScoped(
    supervised(
      "Mail.profiles",
      attempt(() => refreshProfiles()),
    ),
  );
});

const openMail = Effect.gen(function* () {
  if (!runs("mail")) return;
  const host = yield* Host;
  yield* onShutdown(closeImapConnections);
  yield* onShutdown(forgetPendingLabels);
  yield* onShutdown(forgetDeletions);
  yield* onShutdown(openMailSync());
  yield* onShutdown(stopPaging);

  yield* Effect.uninterruptible(attempt(() => host.google.load()));
  const microsoft = host.microsoft;
  yield* Effect.all(
    [
      microsoft ? Effect.uninterruptible(attempt(() => microsoft.load())) : Effect.void,
      Effect.uninterruptible(attempt(loadImapPasswords)),
    ],
    { concurrency: 2, discard: true },
  );
  return { operations: mail, start: supervised("Mail.start", startMail) };
});

export const Mail = Context.Service<Effect.Success<typeof openMail>>("otter/Mail");
export const mailLayer = Layer.effect(Mail, openMail);

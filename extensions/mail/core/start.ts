import * as FiberSet from "effect/FiberSet";
import { openBadge } from "./sync/notifier.ts";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

import { runs, onExtensionChange } from "@otter/runtime/modules";
import { manifest } from "../manifest.ts";
import { watchExtension } from "@otter/runtime/extensions";
import { registerResource } from "@otter/runtime/connections/resources";
import { mailResource } from "./resource.ts";
import { mail } from "./operations/mail.ts";
import { closeImapConnections } from "./providers/imap/connection.ts";
import { forgetDeletions } from "./storage/deletions.ts";
import { forgetPendingLabels } from "./storage/pending-label-writes.ts";
import { stopPaging } from "./sync/live-paging.ts";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import { followMailPreferences } from "./preferences.ts";
import { readSettings, onSettingsChanged } from "@otter/runtime/preferences/settings-store";
import { periodic, subscribe, supervised, onShutdown } from "@otter/runtime/background";

import { refreshMailProfiles, refreshSignatures } from "./accounts/signatures.ts";
import { pruneAttachmentCache } from "./storage/attachment-cache.ts";
import { recoverSchedules, startMailSchedule } from "./sync/mail-schedule.ts";
import { syncAllAccounts, openMailSync, pauseMail } from "./sync/mail-sync.ts";

const autoSync = Effect.gen(function* () {
  const replace = yield* FiberHandle.makeRuntime<never>();
  const sync = syncAllAccounts({ force: true, trigger: "timer" });
  const configure = (seconds: number) => {
    const ms = seconds * 1000;
    replace(ms > 0 ? periodic("Mail.autoSync", ms, sync).pipe(Effect.delay(ms)) : Effect.void);
  };
  const settings = yield* readSettings;
  configure(settings.syncIntervalSeconds);
  yield* subscribe(() =>
    onSettingsChanged((next, patch) => {
      if (patch.syncIntervalSeconds !== undefined) configure(next.syncIntervalSeconds);
    }),
  );
});

const startMail = Effect.gen(function* () {
  yield* autoSync;
  yield* startMailSchedule;
  yield* Effect.forkScoped(supervised("Mail.sync", syncAllAccounts({ force: true })));
  yield* Effect.forkScoped(supervised("Mail.prune", pruneAttachmentCache));
  yield* Effect.forkScoped(supervised("Mail.signatures", refreshSignatures()));
  yield* Effect.forkScoped(supervised("Mail.profiles", refreshMailProfiles()));
});

const openMail = Effect.gen(function* () {
  yield* subscribe(() => registerResource("mail", mailResource));
  if (!runs("mail")) return;
  yield* Effect.addFinalizer(closeImapConnections);
  yield* onShutdown(forgetPendingLabels);
  yield* onShutdown(forgetDeletions);
  const shutdown = openMailSync();
  yield* Effect.addFinalizer(() => Effect.orDie(shutdown));
  yield* onShutdown(stopPaging);
  yield* openBadge;
  yield* followMailPreferences;
  const run = yield* FiberSet.makeRuntime();
  yield* subscribe(() =>
    onExtensionChange(manifest, (enabled) => {
      if (!enabled) run(supervised("Mail.pause", pauseMail));
    }),
  );

  const start = Effect.gen(function* () {
    // Recovery belongs to backend startup. Re-enabling during a send must not mark it interrupted.
    yield* supervised("Mail.recover", recoverSchedules());
    yield* watchExtension(manifest, supervised("Mail.start", startMail));
  });
  return { operations: mail, start };
});

export const Mail = Context.Service<Effect.Success<typeof openMail>>("otter/Mail");
export const mailLayer = Layer.effect(Mail, openMail);

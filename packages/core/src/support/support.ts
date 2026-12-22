import * as Effect from "effect/Effect";
import { attempt } from "@otter/runtime/effects";
import { supportError, type SupportDiagnostics } from "@otter/shared/support";
import { platform } from "@otter/runtime/platform";
import { isSignedIn } from "@otter/extension-mail/core/providers/index";
import { listAccountsEffect } from "@otter/runtime/connections/account-store";
import { turnedOffMailboxes } from "@otter/extension-mail/core/visibility";
import { getSyncStatus } from "@otter/extension-mail/core/sync/mail-sync";
import { errorReportsConfigEffect } from "@otter/runtime/support/error-reports";
import { readSettings } from "@otter/runtime/preferences/settings-store";
import { recentSupportErrors } from "@otter/runtime/support/support-errors";

export const collectSupportDiagnostics = Effect.gen(function* (): Effect.fn.Return<
  SupportDiagnostics,
  Error
> {
  const unavailable: string[] = [];
  const missing = <T>(name: string, value: T) =>
    Effect.sync(() => {
      unavailable.push(name);
      return value;
    });
  const [accounts, settings, shell, reports] = yield* Effect.all(
    [
      listAccountsEffect().pipe(Effect.catch(() => missing("Mailbox metadata", []))),
      readSettings.pipe(Effect.catch(() => missing("Sync settings", null))),
      attempt(() => platform().supportDiagnostics?.() ?? Promise.resolve(null)).pipe(
        Effect.catch(() => missing("Environment / recent errors", null)),
      ),
      errorReportsConfigEffect.pipe(Effect.catch(() => Effect.succeed(null))),
    ],
    { concurrency: "unbounded" },
  );
  const off = turnedOffMailboxes();
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    version: platform().appVersion,
    platform: platform().kind,
    environment: shell?.environment ?? platform().kind,
    syncIntervalSeconds: settings?.syncIntervalSeconds ?? null,
    reportId: reports?.enabled ? reports.reportId : null,
    mailboxes: accounts.map((account, index) => {
      let sync: SupportDiagnostics["mailboxes"][number]["sync"] = null;
      try {
        const state = getSyncStatus(account.id);
        sync = {
          syncing: state.syncing,
          phase: state.phase,
          synced: state.synced,
          total: state.total,
          lastSyncAt: state.lastSyncAt,
          fullSyncDone: state.fullSyncDone,
          error: state.error
            ? supportError(new Date().toISOString(), "mail-sync", state.error)!.category
            : null,
        };
      } catch {
        unavailable.push(`Mailbox ${index + 1} sync status`);
      }
      return {
        mailbox: `Mailbox ${index + 1}`,
        provider: account.provider ?? "gmail",
        enabled: !off.has(account.id),
        authenticated: isSignedIn(account),
        sync,
      };
    }),
    errors: shell?.errors ?? recentSupportErrors(),
    unavailable,
  };
});

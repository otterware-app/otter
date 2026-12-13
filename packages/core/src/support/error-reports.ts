import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import { subscribe, supervised } from "../runtime/background.ts";
import { attempt } from "../runtime/effects.ts";
import type { ErrorReportsConfig } from "@otter/contracts/support";
export type { ErrorReportsConfig } from "@otter/contracts/support";

import { backendCache, captureBackend } from "../runtime/cache.ts";
import { runCommit } from "../runtime/writes.ts";
import { broadcast } from "../runtime/events.ts";
import { readJson, writeJson } from "../runtime/json-file.ts";
import { platform } from "../runtime/platform.ts";
import { getOtterUser, onOtterAccountChange } from "../identity/otter-account.ts";
import { getSettings, onSettingsChanged } from "../preferences/settings-store.ts";

const installation = backendCache(() => ({ id: undefined as Promise<string> | undefined }));

async function loadId() {
  const active = captureBackend();
  const saved = await readJson<{ reportId?: string }>("error-reports.json");
  if (saved?.reportId) return saved.reportId;
  if (!active()) throw new Error("The Otter backend closed.");
  const reportId = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  await runCommit(attempt(() => writeJson("error-reports.json", { reportId })));
  return reportId;
}

function reportId() {
  const current = installation();
  return (current.id ??= loadId().catch((error: unknown) => {
    current.id = undefined;
    throw error;
  }));
}

export async function errorReportsConfig(): Promise<ErrorReportsConfig> {
  const active = captureBackend();
  const [settings, reportIdValue] = await Promise.all([getSettings(), reportId()]);
  if (!active()) throw new Error("The Otter backend closed.");
  const available = platform().errorReports === true;
  const otter = getOtterUser();
  return {
    available,
    enabled: available && settings.errorReports,
    reportId: reportIdValue,
    user: otter
      ? { id: otter.id, email: otter.email, username: otter.name ?? undefined }
      : { id: reportIdValue },
  };
}

export const followErrorReportsConfig = Effect.gen(function* () {
  if (!platform().errorReports) return;
  const run = yield* FiberSet.makeRuntime();
  let revision = 0;
  const changed = () => {
    const request = ++revision;
    run(
      supervised(
        "Support.errorReports",
        attempt(errorReportsConfig).pipe(
          Effect.tap((config) =>
            Effect.sync(() => {
              if (revision === request) broadcast("errorReports:changed", config);
            }),
          ),
        ),
      ),
    );
  };
  yield* subscribe(() => onOtterAccountChange(changed));
  yield* subscribe(() => onSettingsChanged(changed));
});

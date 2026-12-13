import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import { subscribe, supervised } from "../runtime/background.ts";
import { attempt } from "../runtime/effects.ts";
import type { ErrorReportsConfig } from "@otter/contracts/support";
export type { ErrorReportsConfig } from "@otter/contracts/support";

import { broadcast } from "../runtime/events.ts";
import { readJson, writeJson } from "../runtime/json-file.ts";
import { platform } from "../runtime/platform.ts";
import { getOtterUser, onOtterAccountChange } from "../identity/otter-account.ts";
import { getSettings, onSettingsChanged } from "../preferences/settings-store.ts";

let id: Promise<string> | null = null;

function reportId(): Promise<string> {
  id ??= (async () => {
    const saved = await readJson<{ reportId?: string }>("error-reports.json");
    if (saved?.reportId) return saved.reportId;
    const fresh = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
    await writeJson("error-reports.json", { reportId: fresh });
    return fresh;
  })();
  return id;
}

export async function errorReportsConfig(): Promise<ErrorReportsConfig> {
  const [settings, reportIdValue] = await Promise.all([getSettings(), reportId()]);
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
  const run = yield* FiberSet.makeRuntime();
  const changed = () => {
    run(
      supervised(
        "Support.errorReports",
        attempt(errorReportsConfig).pipe(
          Effect.tap((config) => Effect.sync(() => broadcast("errorReports:changed", config))),
        ),
      ),
    );
  };
  yield* subscribe(() => onOtterAccountChange(changed));
  yield* subscribe(() => onSettingsChanged(changed));
});

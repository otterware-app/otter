import * as Option from "effect/Option";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import { subscribe, supervised } from "../background.ts";
import * as Fiber from "effect/Fiber";
import type { ErrorReportsConfig } from "@otter/contracts/support";
export type { ErrorReportsConfig } from "@otter/contracts/support";

import { backendCache, captureBackend } from "../cache.ts";
import { commit } from "../writes.ts";
import { broadcast } from "../events.ts";
import { readJson, writeJson } from "../json-file.ts";
import { platform } from "../platform.ts";
import { getOtterUser, onOtterAccountChange } from "../identity/otter-account.ts";
import { readSettings, onSettingsChanged } from "../preferences/settings-store.ts";

const installation = backendCache(() => ({
  id: undefined as Fiber.Fiber<string, Error> | undefined,
}));
const readReport = S.decodeUnknownOption(S.Struct({ reportId: S.String }));

const loadId = Effect.gen(function* () {
  const active = captureBackend();
  const saved = Option.getOrUndefined(readReport(yield* readJson("error-reports.json")));
  if (saved?.reportId) return saved.reportId;
  if (!active()) return yield* Effect.fail(new Error("The Otter backend closed."));
  const reportId = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  yield* commit(writeJson("error-reports.json", { reportId }));
  return reportId;
});

const reportId = Effect.gen(function* () {
  const current = installation();
  if (current.id) return yield* Fiber.join(current.id);
  const id = yield* Effect.forkDetach(loadId, { startImmediately: true });
  current.id = id;
  id.addObserver((exit) => {
    if (exit._tag === "Failure") current.id = undefined;
  });
  return yield* Fiber.join(id);
});

export const errorReportsConfig = Effect.gen(function* (): Effect.fn.Return<
  ErrorReportsConfig,
  Error
> {
  const active = captureBackend();
  const [settings, reportIdValue] = yield* Effect.all([readSettings, reportId], { concurrency: 2 });
  if (!active()) return yield* Effect.fail(new Error("The Otter backend closed."));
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
});

export const followErrorReportsConfig = Effect.gen(function* () {
  if (!platform().errorReports) return;
  const run = yield* FiberSet.makeRuntime();
  let revision = 0;
  const changed = () => {
    const request = ++revision;
    run(
      supervised(
        "Support.errorReports",
        errorReportsConfig.pipe(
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

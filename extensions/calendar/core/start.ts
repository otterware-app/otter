import * as FiberSet from "effect/FiberSet";
import * as Effect from "effect/Effect";
import { watchExtension } from "@otter/runtime/extensions";
import { registerResource } from "@otter/runtime/connections/resources";
import { calendarResource } from "./resource.ts";
import { supervised, subscribe } from "@otter/runtime/background";
import { manifest } from "../manifest.ts";
import { runs, onExtensionChange } from "@otter/runtime/modules";
import { startCalendarReminders } from "./calendar-reminders.ts";
import { onUiPreferencesChanged } from "@otter/runtime/preferences/preferences";
import { followCalendarsOff, startCalendarSync, pauseCalendars } from "./calendar-sync.ts";
import { openCalendarSync } from "./session.ts";
import { calendar } from "./operations.ts";

const start = Effect.gen(function* () {
  yield* supervised("Calendar.start", startCalendarSync);
  yield* supervised("Calendar.reminders", startCalendarReminders);
});

export const openCalendar = Effect.gen(function* () {
  yield* subscribe(() => registerResource("calendar", calendarResource));
  if (!runs("calendar")) return;
  const stop = openCalendarSync();
  yield* Effect.addFinalizer(() => stop);
  const run = yield* FiberSet.makeRuntime();
  yield* subscribe(() =>
    onUiPreferencesChanged((next) =>
      run(supervised("Calendar.preferences", followCalendarsOff(next["calendar:off"]))),
    ),
  );
  yield* subscribe(() =>
    onExtensionChange(manifest, (enabled) => {
      if (!enabled) run(supervised("Calendar.pause", pauseCalendars));
    }),
  );
  return { operations: calendar, start: Effect.asVoid(watchExtension(manifest, start)) };
});

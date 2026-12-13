import * as Effect from "effect/Effect";
import { onShutdown, supervised } from "../runtime/background.ts";
import { runs } from "../runtime/modules.ts";
import { startCalendarReminders } from "./calendar-reminders.ts";
import { startCalendarSync } from "./calendar-sync.ts";
import { openCalendarSync } from "./session.ts";
import { calendar } from "./operations.ts";

const start = Effect.gen(function* () {
  yield* supervised("Calendar.start", startCalendarSync);
  yield* supervised("Calendar.reminders", startCalendarReminders);
});

export const openCalendar = Effect.gen(function* () {
  if (!runs("calendar")) return;
  yield* onShutdown(openCalendarSync());
  return { operations: calendar, start };
});

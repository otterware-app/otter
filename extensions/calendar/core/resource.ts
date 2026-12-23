import * as Effect from "effect/Effect";
import { removeCalendarLinks } from "@otter/runtime/connections/state";
import { hasTable } from "@otter/runtime/sql-client";
import { removeAccount } from "./calendar-store.ts";
import type { AccountResource } from "@otter/runtime/connections/resources";
import { calendarValue } from "./providers/provider.ts";
import { isUserExtensionEnabled } from "@otter/runtime/modules";
import { manifest } from "../manifest.ts";
import {
  calendarPushed,
  forgetCalendarAccount,
  syncAccountSoon,
  syncDueCalendars,
  turnedOffCalendars,
} from "./calendar-sync.ts";
import { calendarProvider } from "./providers/index.ts";

import { calendarSession, closeCalendarAccount } from "./session.ts";

const available = () => isUserExtensionEnabled(manifest);

export const calendarResource: AccountResource = {
  available,
  enabled: (id) => available() && !turnedOffCalendars().has(id),
  onPush: (email) => (email ? calendarPushed(email) : syncDueCalendars("push")),
  onSignIn: ({ id }) =>
    Effect.sync(() => {
      closeCalendarAccount(id);
      syncAccountSoon(calendarSession(id), 0);
    }),
  stop: forgetCalendarAccount,
  removeData: (id, running) =>
    Effect.gen(function* () {
      if (!running && (yield* hasTable("calendar_events"))) yield* removeAccount(id);
      yield* removeCalendarLinks(id);
    }),
  onGrantLost: (id) => void Effect.runFork(forgetCalendarAccount(id)),
  probe(account) {
    const session = calendarSession(account.id);
    const provider = calendarProvider(account);
    return Effect.gen(function* () {
      if (!provider) return true;
      const result = yield* Effect.exit(
        provider.listCalendars(account.id, session.assertActive).pipe(
          Effect.as(true),
          Effect.catchTag("NoCalendarAccess", () => Effect.succeed(false)),
        ),
      );
      yield* calendarValue(session.assertActive);
      return yield* result;
    });
  },
};

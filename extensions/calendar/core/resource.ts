import { removeCalendarLinks } from "@otter/runtime/connections/state";
import { hasTable } from "@otter/runtime/sqlite";
import { removeAccount } from "./calendar-store.ts";
import type { AccountResource } from "@otter/runtime/connections/resources";
import { evaluate } from "@otter/runtime/effects";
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
import { NoCalendarAccess } from "./providers/provider.ts";
import { calendarSession, closeCalendarAccount } from "./session.ts";

const available = () => isUserExtensionEnabled(manifest);

export const calendarResource: AccountResource = {
  available,
  enabled: (id) => available() && !turnedOffCalendars().has(id),
  onPush: (email) => (email ? calendarPushed(email) : syncDueCalendars("push")),
  onSignIn: ({ id }) =>
    evaluate(() => {
      closeCalendarAccount(id);
      syncAccountSoon(calendarSession(id), 0);
    }),
  stop: forgetCalendarAccount,
  removeData(id, running) {
    if (!running && hasTable("calendar_events")) removeAccount(id);
    removeCalendarLinks(id);
  },
  onGrantLost: forgetCalendarAccount,
  async probe(account) {
    const session = calendarSession(account.id);
    try {
      await calendarProvider(account)?.listCalendars(account.id, session.assertActive);
      session.assertActive();
      return true;
    } catch (error) {
      session.assertActive();
      if (error instanceof NoCalendarAccess) return false;
      throw error;
    }
  },
};

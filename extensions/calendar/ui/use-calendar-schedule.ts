import { calendarKey, sameEvent, currentEvent, personKey } from "./events";
import { useCalendarEvents, useCachedEvent, useTeamEvents } from "./api";
import { getAccountDisplayName } from "@otter/client/account-style";
import { useConnectionAccounts } from "@otter/client/connections";
import { useCalendar } from "./calendar-store";
import { legible } from "./event-style";
import { useCalendarPreferences } from "./preferences";
import type { CalendarRange } from "./dates";
import { defaultCalendarOf, useCalendars } from "./calendars";

export function useCalendarSchedule({ from, to }: CalendarRange) {
  const accounts = useConnectionAccounts().data ?? [];
  const selection = useCalendar((s) => s.selection);
  const draft = useCalendar((s) => s.draft);

  const { showDeclined, defaultCalendar: chosenDefault } = useCalendarPreferences();
  const { mailboxes: calendars, lists, listed, visible, people } = useCalendars(accounts);
  const refs = visible.map((c) => ({
    accountId: c.account.id,
    calendarId: c.info.id,
  }));
  const writable = new Map(listed.map((c) => [c.key, c.info.writable]));
  const visibleKeys = new Set(visible.map((c) => c.key));
  const { data } = useCalendarEvents(refs, from, to);
  const peopleKeys = new Set(people.map((p) => p.key));
  const teamData = useTeamEvents(
    calendars.map((a) => a.id),
    people.map((t) => t.email),
    from,
    to,
  ).data;
  const events = [
    ...(data?.events ?? []).flatMap((e) => {
      if (!visibleKeys.has(calendarKey(e)) || (!showDeclined && e.response === "declined"))
        return [];
      return currentEvent(e, writable) ?? [];
    }),
    ...(teamData?.events ?? []).filter((e) => peopleKeys.has(calendarKey(e))),
  ];
  const colors = new Map<string, string>([
    ...listed.map((c): [string, string] => [c.key, c.color]),
    ...people.map((t): [string, string] => [t.key, t.color]),
  ]);
  const colorOf = (key: string) => legible(colors.get(key) ?? "#8a8a8a");
  const defaultTarget = defaultCalendarOf(visible, chosenDefault);
  const defaultCalendar = defaultTarget
    ? { accountId: defaultTarget.account.id, calendarId: defaultTarget.info.id }
    : null;

  // From the drawer, an event the grid doesn't show (a hidden calendar's, a declined one) opens too.
  const cached = useCachedEvent(selection && !("draft" in selection) ? selection : null);
  const selected =
    selection && !("draft" in selection)
      ? (events.find((event) => sameEvent(event, selection)) ?? currentEvent(cached, writable))
      : null;

  const nameOf = (accountId: string) => {
    const account = calendars.find((a) => a.id === accountId);
    return account ? getAccountDisplayName(account) : accountId;
  };
  const failed = (data?.failed ?? []).flatMap((f) => {
    const found = listed.find((c) => c.key === calendarKey(f));
    return found && f.error !== "noAccess"
      ? [found.info.primary ? nameOf(f.accountId) : found.info.name]
      : [];
  });
  // Sign-ins from before the app read every calendar lack that permission: allowing it signs in
  // again, which upgrades the sign-in in place.
  const needsAccess = calendars.filter((account) =>
    [
      ...(lists ?? []).filter((l) => l.needsAccess).map((l) => l.accountId),
      ...(teamData?.schedules ?? [])
        .filter((s) => s.error === "noAccess" && peopleKeys.has(personKey(s.email)))
        .map((s) => s.accountId),
    ].includes(account.id),
  );
  const agenda = useCalendar((s) => s.agenda);
  const agendaCalendar = listed.find((c) => c.key === agenda);

  const visibleDraft =
    draft && selection && "draft" in selection && writable.has(calendarKey(draft)) ? draft : null;
  return {
    events,
    failed,
    needsAccess,
    agendaCalendar,
    colorOf,
    selected,
    draft: visibleDraft,
    defaultCalendar,
    listed,
  };
}

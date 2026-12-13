import { calendarKey, personKey } from "./events";
import { useCalendarLists } from "./api";
import type { CalendarInfo, AccountCalendars } from "@otter/contracts/calendar";
import { getAccountColor, getAccountDisplayName } from "@otter/client/account-style";
import { useConnectionAccounts } from "@otter/client/connections";
import type { MailAccount } from "@otter/contracts/mail-model";
import { useCalendar } from "./calendar-store";
import {
  calendarPreferences,
  setCalendarPreference,
  useCalendarPreferences,
  type CalendarPreferences,
  type Team,
  type Teammate,
} from "./preferences";

const PEOPLE_COLORS = ["#34c759", "#af52de", "#ff9500", "#00c7be", "#ff2d55", "#5856d6"];

export type ListedCalendar = {
  account: MailAccount;
  info: CalendarInfo;
  key: string;
  color: string;
  on: boolean;
};

/** Someone else's calendar, as busy blocks: on a team, or looked at for now (⌘P). */
export type Person = Teammate & { key: string; color: string; on: boolean };

export type CalendarGroup = {
  id: string;
  title: string;
  hidden: boolean;
} & (
  | { kind: "mailbox"; calendars: ListedCalendar[] }
  | { kind: "team"; team: Team; people: Person[] }
);

/** A group's own on/off, in the same record as its calendars'; core's reminders read it too. */
export const groupKey = (id: string) => `group:${id}`;

/** `off`: the accounts whose calendar is turned off (preferences' `off`). */
export const calendarAccounts = (accounts: MailAccount[], off: string[]) =>
  accounts.filter((a) => a.capabilities?.calendar && !a.signedOut && !off.includes(a.id));

/** Shows and hides calendars and groups, by key. */
export function setShown(changes: Record<string, boolean>): void {
  setCalendarPreference("shown", { ...calendarPreferences().shown, ...changes });
}

/** The mailboxes' calendars, then teams, as the sidebar groups them, and what the Calendar shows. */
export function calendarModel(
  mailboxes: MailAccount[],
  lists: AccountCalendars[] | undefined,
  { shown, colors, teams }: Pick<CalendarPreferences, "shown" | "colors" | "teams">,
  looking: Teammate[] = [],
) {
  const groupHidden = (id: string) => shown[groupKey(id)] === false;
  const mailboxGroups: CalendarGroup[] = mailboxes.flatMap((account) => {
    const infos = lists?.find((l) => l.accountId === account.id)?.calendars ?? [];
    if (!infos.length) return [];
    const hidden = groupHidden(account.id);
    const calendars = infos.map((info) => {
      const key = calendarKey({ accountId: account.id, calendarId: info.id });
      return {
        account,
        info,
        key,
        color: colors[key] ?? (info.primary || !info.color ? getAccountColor(account) : info.color),
        on: !hidden && (shown[key] ?? !info.hiddenByDefault),
      };
    });
    return [
      { id: account.id, title: getAccountDisplayName(account), hidden, kind: "mailbox", calendars },
    ];
  });

  // Someone on two teams, or on a team and looked at, is one calendar in one color.
  const colorOf = new Map<string, string>();
  for (const member of [...teams.flatMap((t) => t.members), ...looking]) {
    const key = personKey(member.email);
    if (!colorOf.has(key))
      colorOf.set(key, colors[key] ?? PEOPLE_COLORS[colorOf.size % PEOPLE_COLORS.length]!);
  }
  const person = (member: Teammate, on: boolean): Person => {
    const key = personKey(member.email);
    return { ...member, key, color: colorOf.get(key)!, on };
  };
  const teamGroups: CalendarGroup[] = teams.map((team) => {
    const hidden = groupHidden(team.id);
    const people = team.members.map((m) =>
      person(m, !hidden && (shown[personKey(m.email)] ?? true)),
    );
    return { id: team.id, title: team.name, hidden, kind: "team", team, people };
  });
  const groups = [...teamGroups, ...mailboxGroups];

  const listed = mailboxGroups.flatMap((g) => (g.kind === "mailbox" ? g.calendars : []));
  const lookingAt = looking.map((m) => person(m, true));
  const visiblePeople = new Map<string, Person>();
  for (const p of [...teamGroups.flatMap((g) => (g.kind === "team" ? g.people : [])), ...lookingAt])
    if (p.on) visiblePeople.set(p.key, p);
  return {
    groups,
    listed,
    visible: listed.filter((c) => c.on),
    lookingAt,
    people: [...visiblePeople.values()],
    /** Every calendar and person a group holds, for "Show only". */
    keys: groups.flatMap((g) =>
      g.kind === "mailbox" ? g.calendars.map((c) => c.key) : g.people.map((p) => p.key),
    ),
  };
}

export function useCalendars(accounts: MailAccount[]) {
  const preferences = useCalendarPreferences();
  const looking = useCalendar((s) => s.team);
  const mailboxes = calendarAccounts(accounts, preferences.off);
  const listsQuery = useCalendarLists(mailboxes.map((a) => a.id));
  return {
    mailboxes,
    listsQuery,
    lists: listsQuery.data,
    ...calendarModel(mailboxes, listsQuery.data, preferences, looking),
  };
}

/** Yours to put events in by default: never someone else's calendar, even one you can edit. */
export const canBeDefault = (c: ListedCalendar) => c.info.writable && c.info.owned;

/**
 * Where new events go: the calendar picked in the sidebar, else the first primary one that takes
 * them; with none of yours shown, someone else's that takes them.
 */
export function defaultCalendarOf(
  calendars: ListedCalendar[],
  chosen: string,
): ListedCalendar | undefined {
  const mine = calendars.filter(canBeDefault);
  return (
    mine.find((c) => c.key === chosen) ??
    mine.find((c) => c.info.primary) ??
    mine[0] ??
    calendars.find((c) => c.info.writable)
  );
}

/** Where new events go, among the calendars the Calendar shows. */
export function useDefaultCalendar(): { accountId: string; calendarId: string } | null {
  const { visible } = useCalendars(useConnectionAccounts().data ?? []);
  const target = defaultCalendarOf(visible, useCalendarPreferences().defaultCalendar);
  return target ? { accountId: target.account.id, calendarId: target.info.id } : null;
}

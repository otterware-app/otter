import type { EventInput } from "@otter/contracts/calendar";
import type {
  CalendarInvite,
  InviteReply,
  InviteSummary,
  RsvpResponse,
} from "../../shared/invites/operations.ts";

type Prop = { name: string; params: Record<string, string>; value: string };

function unfold(ics: string): string[] {
  return ics.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
}

function parseLine(line: string): Prop | null {
  const colon = line.search(/:(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  if (colon < 0) return null;
  const [head, ...paramParts] = line.slice(0, colon).split(";");
  const params: Record<string, string> = {};
  for (const part of paramParts) {
    const eq = part.indexOf("=");
    if (eq > 0) params[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name: head.toUpperCase(), params, value: line.slice(colon + 1) };
}

function unescapeText(value: string): string {
  return value.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");
}

function toIso(prop: Prop | undefined, zones: Zones): { iso: string | null; allDay: boolean } {
  if (!prop) return { iso: null, allDay: false };
  const v = prop.value;
  const date = v.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (date || prop.params.VALUE === "DATE") {
    const parts = date ?? v.match(/^(\d{4})(\d{2})(\d{2})/);
    if (!parts) return { iso: null, allDay: true };
    const [, y, m, d] = parts;
    return { iso: `${y}-${m}-${d}`, allDay: true };
  }
  const dt = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (!dt) return { iso: null, allDay: false };
  const [, y, m, d, hh, mm, ss, z] = dt;
  const local = `${y}-${m}-${d}T${hh}:${mm}:${ss}`;
  if (z) return { iso: `${local}Z`, allDay: false };
  const zone = prop.params.TZID;
  const zoned = zone ? (inZone(local, zone) ?? inVTimezone(local, zones.get(zone))) : null;
  return { iso: zoned ?? local, allDay: false };
}

/** A wall-clock time in an IANA zone as an instant; null for zones Intl doesn't know (Windows names). */
function inZone(local: string, zone: string): string | null {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return null;
  }
  const wall = Date.parse(`${local}Z`);
  const offset = (ms: number) => {
    const p = Object.fromEntries(format.formatToParts(ms).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms;
  };
  const guess = wall - offset(wall);
  return new Date(wall - offset(guess)).toISOString();
}

/**
 * A wall-clock time by the file's own VTIMEZONE: how Exchange names its zones
 * ("GMT Standard Time", Windows names Intl doesn't know). The observance in
 * force is the one whose latest onset comes before the time.
 */
function inVTimezone(local: string, observances: Observance[] | undefined): string | null {
  if (!observances?.length) return null;
  const wall = Date.parse(`${local}Z`);
  const year = new Date(wall).getUTCFullYear();
  let current: { at: number; offset: number } | null = null;
  for (const o of observances) {
    for (const at of [onset(o, year - 1), onset(o, year)]) {
      if (at !== null && at <= wall && (!current || at > current.at))
        current = { at, offset: o.offset };
    }
  }
  const offset = current?.offset ?? observances[0].offset;
  return new Date(wall - offset * 60_000).toISOString();
}

const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** When an observance starts in a year, as wall-clock ms; null before its DTSTART. */
function onset(o: Observance, year: number): number | null {
  const m = o.start.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/);
  if (!m) return null;
  const [, y, mo, d, hh, mm, ss] = m.map(Number);
  if (year < y) return null;
  if (!o.rule) return Date.UTC(y, mo - 1, d, hh, mm, ss);
  const { month, nth, weekday } = o.rule;
  let day: number;
  if (nth > 0) {
    const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    day = 1 + ((weekday - first + 7) % 7) + (nth - 1) * 7;
  } else {
    const lastDate = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const last = new Date(Date.UTC(year, month - 1, lastDate)).getUTCDay();
    day = lastDate - ((last - weekday + 7) % 7) + (nth + 1) * 7;
  }
  return Date.UTC(year, month - 1, day, hh, mm, ss);
}

function observance(props: Prop[]): Observance | null {
  const to = get(props, "TZOFFSETTO")?.value.match(/^([+-])(\d{2})(\d{2})/);
  const start = get(props, "DTSTART")?.value;
  if (!to || !start) return null;
  const offset = (to[1] === "-" ? -1 : 1) * (Number(to[2]) * 60 + Number(to[3]));
  const rrule = Object.fromEntries(
    (get(props, "RRULE")?.value ?? "").split(";").map((part) => part.split("=")),
  ) as Record<string, string | undefined>;
  const byDay = rrule.BYDAY?.match(/^([+-]?\d)?(SU|MO|TU|WE|TH|FR|SA)$/);
  const rule =
    rrule.FREQ === "YEARLY" && rrule.BYMONTH && byDay
      ? {
          month: Number(rrule.BYMONTH),
          nth: Number(byDay[1] ?? 1),
          weekday: WEEKDAYS.indexOf(byDay[2]),
        }
      : null;
  return { start, offset, rule };
}

function endOf(event: Prop[], start: { iso: string | null; allDay: boolean }, zones: Zones) {
  const end = toIso(get(event, "DTEND"), zones);
  const duration = get(event, "DURATION")?.value.match(
    /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/,
  );
  if (end.iso || !start.iso || !duration) return end;
  const [w, d, h, m, sec] = duration.slice(1).map((n) => Number(n ?? 0));
  const ms = ((((w * 7 + d) * 24 + h) * 60 + m) * 60 + sec) * 1000;
  if (!start.allDay)
    return { iso: new Date(new Date(start.iso).getTime() + ms).toISOString(), allDay: false };
  const day = new Date(`${start.iso}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + Math.max(1, Math.round(ms / 86_400_000)));
  return { iso: day.toISOString().slice(0, 10), allDay: true };
}

type Observance = {
  start: string;
  /** Minutes east of UTC. */
  offset: number;
  rule: { month: number; nth: number; weekday: number } | null;
};
type Zones = Map<string, Observance[]>;

type ParsedIcs = {
  method: string;
  prodId: string;
  event: Prop[];
  zones: Zones;
};

const isEdge = (prop: Prop, edge: "BEGIN" | "END", ...blocks: string[]) =>
  prop.name === edge && blocks.includes(prop.value.toUpperCase());

function splitFirstEvent(ics: string): { calendar: Prop[]; event: Prop[] } {
  const calendar: Prop[] = [];
  const event: Prop[] = [];
  let inEvent = false;
  for (const line of unfold(ics)) {
    const prop = parseLine(line);
    if (!prop) continue;
    if (isEdge(prop, "BEGIN", "VEVENT")) {
      if (event.length > 0) break;
      inEvent = true;
    } else if (isEdge(prop, "END", "VEVENT")) inEvent = false;
    else (inEvent ? event : calendar).push(prop);
  }
  return { calendar, event };
}

function zonesOf(calendar: Prop[]): Zones {
  const zones: Zones = new Map();
  let zone = "";
  let observed: Prop[] | null = null;
  for (const prop of calendar) {
    if (isEdge(prop, "BEGIN", "STANDARD", "DAYLIGHT")) observed = [];
    else if (isEdge(prop, "END", "STANDARD", "DAYLIGHT")) {
      const found = zone && observed ? observance(observed) : null;
      if (found) zones.set(zone, [...(zones.get(zone) ?? []), found]);
      observed = null;
    } else if (observed) observed.push(prop);
    else if (prop.name === "TZID") zone = prop.value;
  }
  return zones;
}

function parseIcs(ics: string): ParsedIcs | null {
  const { calendar, event } = splitFirstEvent(ics);
  if (event.length === 0) return null;
  const last = (name: string) => calendar.findLast((prop) => prop.name === name)?.value ?? "";
  return {
    method: last("METHOD").toUpperCase(),
    prodId: last("PRODID"),
    event,
    zones: zonesOf(calendar),
  };
}

const get = (event: Prop[], name: string) => event.find((p) => p.name === name);
const mailto = (value: string) =>
  value
    .replace(/^mailto:/i, "")
    .trim()
    .toLowerCase();

const ANSWERS: Record<string, RsvpResponse> = {
  ACCEPTED: "accepted",
  DECLINED: "declined",
  TENTATIVE: "tentative",
};

function replyOf(event: Prop[], accountId: string, prodId: string): InviteReply | null {
  const attendee = event.find(
    (p) => p.name === "ATTENDEE" && ANSWERS[p.params.PARTSTAT?.toUpperCase() ?? ""],
  );
  if (!attendee) return null;
  const email = mailto(attendee.value);
  const comment = get(event, "COMMENT")?.value ?? attendee.params["X-RESPONSE-COMMENT"];
  return {
    name: attendee.params.CN ?? "",
    email,
    you: email === accountId.toLowerCase(),
    response: ANSWERS[attendee.params.PARTSTAT!.toUpperCase()],
    comment: comment ? unescapeText(comment).trim() || null : null,
    noteInBody: /microsoft/i.test(prodId),
  };
}

type ParsedInvitation = {
  invite: Omit<InviteSummary, "superseded" | "updated" | "movedFrom">;
  response: CalendarInvite["response"];
  description?: string;
  endAllDay: boolean;
};

export function parseInvitation(text: string, accountId: string): ParsedInvitation | null {
  const ics = parseIcs(text);
  if (!ics) return null;
  const { event, method, zones, prodId } = ics;
  const uid = get(event, "UID")?.value;
  if (!uid) return null;
  const start = toIso(get(event, "DTSTART"), zones);
  const end = endOf(event, start, zones);
  const organizer = get(event, "ORGANIZER");
  const location = get(event, "LOCATION")?.value;
  const description = get(event, "DESCRIPTION")?.value;
  const mine = event.find(
    (p) => p.name === "ATTENDEE" && mailto(p.value) === accountId.toLowerCase(),
  );
  return {
    invite: {
      uid,
      method,
      summary: unescapeText(get(event, "SUMMARY")?.value ?? "(no title)"),
      start: start.iso,
      end: end.iso,
      allDay: start.allDay,
      location: location ? unescapeText(location) : null,
      organizer: organizer
        ? { name: organizer.params.CN ?? "", email: mailto(organizer.value) }
        : null,
      sequence: Number(get(event, "SEQUENCE")?.value ?? 0) || 0,
      cancelled: method === "CANCEL" || get(event, "STATUS")?.value.toUpperCase() === "CANCELLED",

      reply: method === "REPLY" ? replyOf(event, accountId, prodId) : null,
    },
    response: ANSWERS[mine?.params.PARTSTAT?.toUpperCase() ?? ""] ?? "needsAction",
    description: description ? unescapeText(description) : undefined,
    endAllDay: end.allDay,
  };
}

export function eventInput({ invite, description, endAllDay }: ParsedInvitation): EventInput {
  const { summary, start, end, allDay, location } = invite;
  if (!start) throw new Error("This invitation has no start time.");
  return {
    title: summary || "(no title)",
    start: allDay ? start : new Date(start).toISOString(),
    ...(end ? { end: endAllDay ? end : new Date(end).toISOString() } : {}),
    allDay,
    location: location || undefined,
    description,
  };
}

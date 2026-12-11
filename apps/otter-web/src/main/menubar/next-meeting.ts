import type { CalEvent } from "../calendar/api";
import { HOUR, MINUTE } from "../calendar/dates";

const span = (ms: number) => {
  const minutes = Math.max(1, Math.ceil(ms / MINUTE));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
};

const short = (title: string) => (title.length > 24 ? `${title.slice(0, 23).trimEnd()}…` : title);

const counts = (e: CalEvent) => !e.allDay && e.status !== "cancelled" && e.response !== "declined";

/**
 * As Notion Calendar: "Standup in 12m", then "Standup · 5m left" once it's on; nothing when no
 * meeting starts within `hours`, so the menu bar keeps its room.
 */
export function nextMeetingText(events: CalEvent[], now: number, hours: number): string {
  const timed = events.filter(counts).toSorted((a, b) => a.startMs - b.startMs);
  const next =
    timed.find((e) => e.startMs <= now && e.endMs > now) ??
    timed.find((e) => e.startMs > now && e.startMs - now <= hours * HOUR);
  if (!next) return "";
  const title = short(next.title || "Untitled event");
  return next.startMs <= now
    ? `${title} · ${span(next.endMs - now)} left`
    : `${title} in ${span(next.startMs - now)}`;
}

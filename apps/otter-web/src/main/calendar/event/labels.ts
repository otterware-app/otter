import { getAccountDisplayName } from "@otter/client/mail/account-style";
import type { ListedCalendar } from "../calendars";

export const dayLabel = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

/** A description as text: Google's may be HTML (an invitation's paragraphs, breaks, entities). */
export function plainText(description: string): string {
  if (!/<[a-z][^>]*>/i.test(description)) return description;
  const lines = description.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(?:p|div|li|h\d)>/gi, "$&\n");
  // Parsed, never shown as HTML: nothing in it runs.
  const text = new DOMParser().parseFromString(lines, "text/html").body.textContent ?? "";
  return text.replace(/\n{3,}/g, "\n\n").trim();
}

export function calendarLabel(calendar: ListedCalendar | undefined): string | undefined {
  if (!calendar) return undefined;
  return calendar.info.primary ? getAccountDisplayName(calendar.account) : calendar.info.name;
}

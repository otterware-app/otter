import { weekNumber } from "../calendar/dates";

type ClockPart = { text: string } | { field: string; count: number };

/** A date pattern as macOS writes them ("EEE d MMM HH:mm"): letters are fields, 'quoted' text is kept. */
export function parseClock(pattern: string): ClockPart[] {
  const parts: ClockPart[] = [];
  const text = (t: string) => {
    const last = parts[parts.length - 1];
    if (last && "text" in last) last.text += t;
    else parts.push({ text: t });
  };
  for (let i = 0; i < pattern.length;) {
    const c = pattern[i]!;
    if (c === "'") {
      if (pattern[i + 1] === "'") {
        text("'");
        i += 2;
        continue;
      }
      let quoted = "";
      i++;
      while (i < pattern.length) {
        if (pattern[i] === "'" && pattern[i + 1] === "'") {
          quoted += "'";
          i += 2;
        } else if (pattern[i] === "'") {
          i++;
          break;
        } else quoted += pattern[i++];
      }
      text(quoted);
    } else if (/[A-Za-z]/.test(c)) {
      let count = 1;
      while (pattern[i + count] === c) count++;
      parts.push({ field: c, count });
      i += count;
    } else {
      text(c);
      i++;
    }
  }
  return parts;
}

export const clockShowsSeconds = (pattern: string) =>
  parseClock(pattern).some((p) => "field" in p && p.field === "s");

const pad = (n: number, count: number) => String(n).padStart(count, "0");

const named = (
  date: Date,
  locale: string | undefined,
  options: Intl.DateTimeFormatOptions,
): string => new Intl.DateTimeFormat(locale, options).format(date);

const width = (count: number) => (count >= 5 ? "narrow" : count === 4 ? "long" : "short");

function field(date: Date, letter: string, count: number, locale: string | undefined): string {
  const hours = date.getHours();
  switch (letter) {
    case "E":
      return named(date, locale, { weekday: width(count) });
    case "d":
      return pad(date.getDate(), count);
    case "M":
    case "L":
      return count >= 3
        ? named(date, locale, { month: width(count) })
        : pad(date.getMonth() + 1, count);
    case "y":
      return count === 2 ? pad(date.getFullYear() % 100, 2) : pad(date.getFullYear(), count);
    case "H":
      return pad(hours, count);
    case "h":
      return pad(hours % 12 || 12, count);
    case "k":
      return pad(hours || 24, count);
    case "K":
      return pad(hours % 12, count);
    case "m":
      return pad(date.getMinutes(), count);
    case "s":
      return pad(date.getSeconds(), count);
    case "a":
      return (
        new Intl.DateTimeFormat(locale, { hour: "numeric", hour12: true })
          .formatToParts(date)
          .find((p) => p.type === "dayPeriod")?.value ?? (hours < 12 ? "AM" : "PM")
      );
    case "w":
      return pad(weekNumber(date), count);
    default:
      return letter.repeat(count);
  }
}

export function formatClock(pattern: string, date: Date, locale?: string): string {
  return parseClock(pattern)
    .map((p) => ("text" in p ? p.text : field(date, p.field, p.count, locale)))
    .join("");
}

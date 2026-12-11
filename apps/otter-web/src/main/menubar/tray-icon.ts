import { hasGuests, type CalEvent } from "../calendar/api";
import { MINUTE } from "../calendar/dates";
import type { MenuBarIcon } from "../calendar/preferences";

const SCALE = 2;
const HEIGHT = 18;
const BOX = 16;
const RADIUS = 4;
const FONT_SIZE = 11.5;

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/** What the icon says: the day, with the month and weekday as the locale writes them, if asked for. */
export function iconText(now: Date, month: boolean, weekday: boolean): string {
  if (!month && !weekday) return String(now.getDate());
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    ...(month ? { month: "short" } : {}),
    ...(weekday ? { weekday: "short" } : {}),
  }).format(now);
}

/**
 * The menu bar icon as a PNG data URL: black on clear at 2x for an 18pt-high template image, which
 * macOS tints for the menu bar. Itsycal's look: the day in a rounded square, outlined or filled
 * (the number knocked out), and a dot at its corner while a meeting is on or about to start.
 */
export function drawTrayIcon(style: MenuBarIcon, text: string, meeting: boolean): string | null {
  if (style === "none") return null;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const font = `${style === "filled" ? 700 : 600} ${FONT_SIZE}px system-ui, -apple-system, sans-serif`;
  ctx.font = font;
  const textWidth = Math.ceil(ctx.measureText(text).width);
  const boxWidth = Math.max(4 + textWidth + 4, 17);
  const width = boxWidth + (meeting ? 3 : 0);
  canvas.width = width * SCALE;
  canvas.height = HEIGHT * SCALE;
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = "#000";
  ctx.strokeStyle = "#000";
  const top = (HEIGHT - BOX) / 2;

  ctx.font = font;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (style === "filled") {
    roundRect(ctx, 0, top, boxWidth, BOX, RADIUS);
    ctx.fill();
    ctx.globalCompositeOperation = "destination-out";
    ctx.fillText(text, boxWidth / 2, top + BOX / 2 + 0.5);
    ctx.globalCompositeOperation = "source-over";
  } else {
    ctx.lineWidth = 1;
    roundRect(ctx, 0.5, top + 0.5, boxWidth - 1, BOX - 1, RADIUS - 0.5);
    ctx.stroke();
    ctx.fillText(text, boxWidth / 2, top + BOX / 2 + 0.5);
  }

  if (meeting) {
    const x = width - 3;
    const y = top + 3;
    // A clear ring parts the dot from the square's corner.
    ctx.globalCompositeOperation = "destination-out";
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalCompositeOperation = "source-over";
    ctx.beginPath();
    ctx.arc(x, y, 3, 0, Math.PI * 2);
    ctx.fill();
  }
  return canvas.toDataURL("image/png");
}

/** A meeting (a call to join, or guests) on now or starting in the next 10 minutes. */
export function meetingSoon(events: CalEvent[], now: number): boolean {
  return events.some(
    (e) =>
      !e.allDay &&
      e.response !== "declined" &&
      (e.meetingLink || hasGuests(e)) &&
      e.startMs - 10 * MINUTE <= now &&
      now < e.endMs,
  );
}

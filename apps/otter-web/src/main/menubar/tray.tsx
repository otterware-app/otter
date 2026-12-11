import { useEffect, useRef, useState } from "react";
import { MENU_BAR_SET_TRAY, MENU_BAR_TICK, type MenuBarTray } from "@otter/contracts";
import type { CalEvent } from "../calendar/api";
import { MINUTE } from "../calendar/dates";
import { useCalendarPreferences } from "../calendar/preferences";
import { features } from "../features";
import { clockShowsSeconds, formatClock } from "./clock-format";
import { nextMeetingText } from "./next-meeting";
import { playChime } from "./sounds";
import { tellMain } from "./to-main";
import { drawTrayIcon, iconText, meetingSoon } from "./tray-icon";

/**
 * The time the tray shows: main says when a minute begins (and when the Mac wakes); a clock
 * with seconds, or a running timer, counts each second here. Without main (the web), a timer.
 */
function useTrayNow(everySecond: boolean): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const update = () => setNow(new Date());
    const stops: (() => void)[] = [];
    if (features.menuBar) stops.push(window.desktopBridge.on(MENU_BAR_TICK, update));
    if (everySecond) {
      const timer = setInterval(update, 1000);
      stops.push(() => clearInterval(timer));
    } else if (!features.menuBar) {
      let timer: ReturnType<typeof setTimeout>;
      const next = () => {
        timer = setTimeout(
          () => {
            update();
            next();
          },
          MINUTE - (Date.now() % MINUTE),
        );
      };
      next();
      stops.push(() => clearTimeout(timer));
    }
    update();
    return () => stops.forEach((stop) => stop());
  }, [everySecond]);
  return now;
}

const remaining = (ms: number) => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/**
 * Draws the menu bar's item and sends it to main when it changes: the icon, then the timer or the
 * clock, then the next meeting. With none of them, main takes the item away.
 */
export function Tray({ events, timerEnd }: { events: CalEvent[]; timerEnd: number | null }) {
  const prefs = useCalendarPreferences();
  const now = useTrayNow(timerEnd !== null || clockShowsSeconds(prefs.menuBarClock));
  const at = now.getTime();
  const clock =
    timerEnd !== null
      ? remaining(timerEnd - at)
      : prefs.menuBarClock
        ? formatClock(prefs.menuBarClock, now)
        : "";
  const meeting = prefs.menuBarNextMeeting
    ? nextMeetingText(events, at, prefs.menuBarMeetingHours)
    : "";
  const title = [clock, meeting].filter(Boolean).join("   ");
  const image = drawTrayIcon(
    prefs.menuBarIcon,
    iconText(now, prefs.menuBarMonth, prefs.menuBarWeekday),
    prefs.menuBarMeetingDot && meetingSoon(events, at),
  );
  const tooltip = now.toLocaleDateString(undefined, { dateStyle: "full" });

  const sent = useRef("");
  useEffect(() => {
    const tray: MenuBarTray = { image, title, tooltip };
    const key = JSON.stringify(tray);
    if (key === sent.current) return;
    sent.current = key;
    tellMain(MENU_BAR_SET_TRAY, tray);
  }, [image, title, tooltip]);

  const hour = now.getMinutes() === 0 ? now.getHours() : null;
  // Not on opening at the top of the hour: only when the hour comes.
  const chimed = useRef(hour);
  useEffect(() => {
    if (hour === null) {
      chimed.current = null;
      return;
    }
    if (!prefs.menuBarChime || chimed.current === hour) return;
    chimed.current = hour;
    playChime();
  }, [hour, prefs.menuBarChime]);
  return null;
}

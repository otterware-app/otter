import { useEffect, useState } from "react";
import { playTimerDone } from "./sounds";

const KEY = "calendar:menu-bar-timer";

function readEnd(): number | null {
  try {
    const end = Number(localStorage.getItem(KEY));
    return end > Date.now() ? end : null;
  } catch {
    return null;
  }
}

function saveEnd(end: number | null): void {
  try {
    if (end) localStorage.setItem(KEY, String(end));
    else localStorage.removeItem(KEY);
  } catch {
    // Kept only while the window is open.
  }
}

/** Itsycal's countdown: when it ends, a notification and a sound. Its end, not a count, is kept. */
export function useCountdown() {
  const [end, setEnd] = useState(readEnd);
  const [minutes, setMinutes] = useState(0);
  useEffect(() => {
    if (end === null) return;
    const timer = setTimeout(
      () => {
        setEnd(null);
        saveEnd(null);
        playTimerDone();
        if ("Notification" in window && Notification.permission === "granted") {
          const notice = new Notification("Timer done", {
            body: minutes ? `Your ${minutes}-minute timer is up.` : "Your timer is up.",
          });
          notice.addEventListener("click", () => notice.close());
        }
      },
      Math.max(0, end - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [end, minutes]);
  return {
    end,
    start(next: number) {
      const at = Date.now() + next * 60_000;
      setMinutes(next);
      setEnd(at);
      saveEnd(at);
      if ("Notification" in window && Notification.permission === "default")
        void Notification.requestPermission();
    },
    stop() {
      setEnd(null);
      saveEnd(null);
    },
  };
}

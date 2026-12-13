import { useLayoutEffect, useRef, useState, type MutableRefObject } from "react";
import { useLatest } from "@otter/client/use-latest";
import { sameDay } from "../dates";
import { HOUR_PX } from "./layout";

export const GUTTER_PX = 56;
const GLIDE_MS = 200;

export function useGridScroll(
  days: Date[],
  visible: number,
  buffer: number,
  stepRef: MutableRefObject<((days: number) => void) | null>,
  onSettle: (shift: number) => void,
  onPeek: (shift: number) => void,
) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [colW, setColW] = useState(0);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      const next = (el.clientWidth - GUTTER_PX) / visible;
      if (next > 0) setColW((prev) => (prev === next ? prev : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [visible]);
  // Sideways, Notion Calendar's way: it scrolls freely, rests on a day, and
  // the strip re-centres on where it rested, so it never runs out.
  const firstDay = days[0].getTime();
  const onSettleRef = useLatest(onSettle);
  const onPeekRef = useLatest(onPeek);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !colW) return;
    el.scrollLeft = buffer * colW;
    let timer: ReturnType<typeof setTimeout>;
    let glide = 0;
    let peeked = 0;
    onPeekRef.current(0);
    // Where a glide is headed: steps taken mid-glide add up from there.
    let aim: number | null = null;
    // At rest between days: glide onto the nearest, then settle there.
    // (Not CSS snapping: a mouse wheel's steps would each be pulled back.)
    const rest = () => {
      const nearest = Math.round(el.scrollLeft / colW) * colW;
      if (Math.abs(nearest - el.scrollLeft) > 1) {
        el.scrollTo({ left: nearest, behavior: "smooth" });
        return;
      }
      aim = null;
      const shift = Math.round(el.scrollLeft / colW) - buffer;
      if (shift) onSettleRef.current(shift);
    };
    const scroll = () => {
      const leading = Math.round(el.scrollLeft / colW) - buffer;
      if (leading !== peeked) {
        peeked = leading;
        onPeekRef.current(leading);
      }
      clearTimeout(timer);
      if (!glide) timer = setTimeout(rest, 140);
    };
    el.addEventListener("scroll", scroll, { passive: true });
    // A step glides in GLIDE_MS and settles as it lands: the browser's smooth scroll takes
    // the better part of a second over a week.
    stepRef.current = (n) => {
      const max = el.scrollWidth - el.clientWidth;
      aim = Math.min(max, Math.max(0, (aim ?? el.scrollLeft) + n * colW));
      const from = el.scrollLeft;
      const to = aim;
      const start = performance.now();
      cancelAnimationFrame(glide);
      const frame = (time: number) => {
        const t = Math.min(1, (time - start) / GLIDE_MS);
        el.scrollLeft = from + (to - from) * (1 - (1 - t) ** 3);
        if (t < 1) {
          glide = requestAnimationFrame(frame);
          return;
        }
        glide = 0;
        clearTimeout(timer);
        rest();
      };
      glide = requestAnimationFrame(frame);
    };
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(glide);
      el.removeEventListener("scroll", scroll);
      stepRef.current = null;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new first day cancels a glide before the new strip centres.
  }, [firstDay, colW, buffer, stepRef, onSettleRef, onPeekRef]);

  const [openingHour] = useState(() => {
    const today = new Date();
    return days.some((d) => sameDay(d, today)) ? Math.max(0, today.getHours() - 2) : 8;
  });
  useLayoutEffect(() => {
    const scroll = () => {
      if (scrollRef.current) scrollRef.current.scrollTop = openingHour * HOUR_PX;
    };
    scroll();
    // The scroll area measures itself after mounting; again once it has.
    const frame = requestAnimationFrame(scroll);
    return () => cancelAnimationFrame(frame);
  }, [openingHour]);

  return { scrollRef, colW };
}

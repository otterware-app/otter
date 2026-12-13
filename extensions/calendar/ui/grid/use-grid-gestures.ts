import { useRef, useState, type PointerEvent } from "react";
import { useCalendar, type DraftEvent } from "../calendar-store";
import { atMinute, daysBetween, MINUTE, addDays } from "../dates";
import {
  type CalEvent,
  type CalendarRef,
  calendarKey,
  eventKey,
  eventTimes,
  sameEvent,
  hasGuests,
} from "../events";
import type { CalendarActions } from "../actions";
import { HOUR_PX } from "./layout";

const SNAP = 15;

type Move = { key: string; startMs: number; endMs: number };
type Gesture = { pointerId: number; day: number; date: number } & (
  | { kind: "create"; target: CalendarRef; anchor: number; draft?: DraftEvent }
  | {
      kind: "move" | "resize";
      event: CalEvent;
      x: number;
      y: number;
      minute: number;
      preview?: Move;
    }
);

export function draggedEvent(events: CalEvent[], before: CalEvent): CalEvent | undefined {
  return events.find(
    (e) =>
      sameEvent(e, before) &&
      !e.readOnly &&
      !e.allDay &&
      e.startMs === before.startMs &&
      e.endMs === before.endMs,
  );
}

export function moveTimes(event: CalEvent, from: Date, to: Date, minutes: number) {
  // A column can span a hidden weekend or a clock change. Preserve the local start and elapsed duration.
  const next = addDays(new Date(event.startMs), daysBetween(from, to));
  const startMs = next.setMinutes(next.getMinutes() + minutes);
  return { startMs, endMs: startMs + (event.endMs - event.startMs) };
}

export function useGridGestures(
  days: Date[],
  events: CalEvent[],
  defaultCalendar: CalendarRef | null,
  actions: CalendarActions,
) {
  const columnsRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const lastPress = useRef<{ date: number; slot: number; at: number; target: string } | null>(null);
  const [preview, setPreview] = useState<Move | null>(null);
  const [creating, setCreating] = useState<DraftEvent | null>(null);
  const select = useCalendar((s) => s.select);
  const setDraft = useCalendar((s) => s.setDraft);
  const pointAt = (clientX: number, clientY: number) => {
    const rect = columnsRef.current!.getBoundingClientRect();
    const day = Math.min(
      days.length - 1,
      Math.max(0, Math.floor(((clientX - rect.left) / rect.width) * days.length)),
    );
    const raw = ((clientY - rect.top) / HOUR_PX) * 60;
    const minute = Math.min(24 * 60, Math.max(0, raw));
    return { day, minute };
  };
  const snap = (minute: number) => Math.round(minute / SNAP) * SNAP;

  const onColumnsDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !defaultCalendar || gesture.current) return;
    if ((e.target as HTMLElement).closest("[data-event]")) return;
    const { day, minute } = pointAt(e.clientX, e.clientY);
    const anchor = Math.min(24 * 60 - SNAP, Math.floor(minute / SNAP) * SNAP);
    const last = lastPress.current;
    const date = days[day].getTime();
    const target = calendarKey(defaultCalendar);
    lastPress.current = { date, slot: anchor, at: e.timeStamp, target };
    if (
      last?.date === date &&
      last.target === target &&
      last.slot === anchor &&
      e.timeStamp - last.at < 500
    ) {
      lastPress.current = null;
      e.stopPropagation();
      const startMs = atMinute(days[day], anchor);
      setDraft({ ...defaultCalendar, startMs, endMs: startMs + SNAP * MINUTE, allDay: false });
      return;
    }
    if (useCalendar.getState().selection) return;
    gesture.current = {
      kind: "create",
      pointerId: e.pointerId,
      day,
      date,
      anchor,
      target: defaultCalendar,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  };

  const onEventDown = (e: PointerEvent<HTMLElement>, event: CalEvent, resize: boolean) => {
    if (e.button !== 0 || gesture.current) return;
    e.stopPropagation();
    lastPress.current = null;
    if (event.readOnly) {
      select({ accountId: event.accountId, calendarId: event.calendarId, id: event.id });
      return;
    }
    const { day, minute } = pointAt(e.clientX, e.clientY);
    gesture.current = {
      kind: resize ? "resize" : "move",
      event,
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      day,
      minute,
      date: days[day].getTime(),
    };
    columnsRef.current!.setPointerCapture(e.pointerId);
  };

  const onCancel = (e: PointerEvent<HTMLDivElement>) => {
    if (gesture.current?.pointerId !== e.pointerId) return;
    gesture.current = null;
    lastPress.current = null;
    setPreview(null);
    setCreating(null);
  };

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (g?.pointerId !== e.pointerId) return;
    if (days[g.day]?.getTime() !== g.date) return onCancel(e);
    const { day, minute } = pointAt(e.clientX, e.clientY);
    if (g.kind === "create") {
      if (!g.draft && day === g.day && Math.abs(minute - g.anchor) < SNAP / 2) return;
      lastPress.current = null;
      const anchor = atMinute(days[g.day], g.anchor);
      const point = atMinute(days[day], snap(minute));
      const [startMs, endMs] = point > anchor ? [anchor, point] : [point, anchor + SNAP * MINUTE];
      g.draft = { ...g.target, startMs, endMs, allDay: false };
      setCreating(g.draft);
      return;
    }
    if (!g.preview && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 4) return;
    const { event } = g;
    const times =
      g.kind === "move"
        ? moveTimes(event, days[g.day], days[day], snap(minute - g.minute))
        : {
            startMs: event.startMs,
            endMs: Math.max(event.startMs + SNAP * MINUTE, atMinute(days[day], snap(minute))),
          };
    g.preview = { key: eventKey(event), ...times };
    setPreview(g.preview);
  };

  const onUp = (e: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (g?.pointerId !== e.pointerId) return;
    if (days[g.day]?.getTime() !== g.date) return onCancel(e);
    gesture.current = null;
    if (g.kind === "create") {
      setCreating(null);
      if (
        g.draft &&
        defaultCalendar &&
        calendarKey(defaultCalendar) === calendarKey(g.target) &&
        !useCalendar.getState().selection
      )
        setDraft(g.draft);
      return;
    }
    setPreview(null);
    const event = draggedEvent(events, g.event);
    if (!event) return;
    const moved = g.preview;
    if (!moved) {
      select({ accountId: event.accountId, calendarId: event.calendarId, id: event.id });
      return;
    }
    if (moved.startMs === event.startMs && moved.endMs === event.endMs) return;
    actions.update(event, eventTimes(moved.startMs, moved.endMs, false), hasGuests(event));
  };

  return { columnsRef, preview, creating, onEventDown, onColumnsDown, onMove, onUp, onCancel };
}

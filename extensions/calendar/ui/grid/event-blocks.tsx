import type { PointerEvent } from "react";
import { minutesOfDay, timeLabel } from "../dates";
import { eventStyle, isPending, rangeLabel } from "../event-style";
import { cn } from "@otter/ui/lib/utils";
import { type CalEvent, calendarKey, eventKey } from "../events";
import { allDayLanes, blockPosition, HOUR_PX } from "./layout";

function stackOrder(dragging: boolean, selected: boolean) {
  if (dragging) return 20;
  return selected ? 10 : 1;
}

const ONE_LINE_PX = 36;
const TWO_LINES_PX = 48;

function EventTitle({
  event,
  height,
  selected,
}: {
  event: CalEvent;
  height: number;
  selected: boolean;
}) {
  const short = height < ONE_LINE_PX;
  return (
    <span
      className={cn(
        "min-w-0 font-medium @min-[5rem]:text-xs @min-[5rem]:leading-[14px]",
        short ? "truncate @max-[2rem]:text-clip" : "line-clamp-2 shrink-0 wrap-anywhere",
        !short && height < TWO_LINES_PX && "@min-[4rem]:line-clamp-1",
        event.response === "declined" && "line-through",
        !selected && "text-foreground",
      )}
    >
      {event.title}
    </span>
  );
}

function EventTime({
  startMs,
  range,
  short,
  selected,
}: {
  startMs: number;
  range: string;
  short: boolean;
  selected: boolean;
}) {
  return (
    <span
      className={cn(
        "shrink-0 truncate tabular-nums",
        short ? "@max-[7rem]:sr-only" : "@max-[4rem]:sr-only",
        selected
          ? "opacity-80"
          : "text-[color-mix(in_srgb,var(--event-color)_45%,var(--color-foreground))]",
      )}
    >
      <span className={short ? undefined : "@min-[7rem]:hidden"}>
        {timeLabel(new Date(startMs))}
      </span>
      {!short ? <span className="@max-[7rem]:hidden">{range}</span> : null}
    </span>
  );
}

function unselectedTone(event: CalEvent) {
  return cn(isPending(event) && "border-dashed", event.response === "declined" && "opacity-55");
}

export function TimedEvent({
  event,
  dayStart,
  col,
  cols,
  color,
  selected,
  dragging,
  onPointerDown,
}: {
  event: CalEvent;
  dayStart: number;
  col: number;
  cols: number;
  color: string;
  selected: boolean;
  dragging: boolean;
  onPointerDown: (e: PointerEvent<HTMLElement>, event: CalEvent, resize: boolean) => void;
}) {
  const { top, height } = blockPosition(dayStart, event.startMs, event.endMs, 18);
  const short = height < ONE_LINE_PX;
  const range = rangeLabel(event.startMs, event.endMs);
  return (
    <div
      data-event=""
      data-event-key={eventKey(event)}
      title={`${event.title} · ${range}`}
      onPointerDown={(e) => onPointerDown(e, event, false)}
      style={{
        ...eventStyle(color, event, selected),
        top: top + 1,
        height: height - 2,
        left: `calc(${(col / cols) * 100}% + 1px)`,
        width: `calc(${100 / cols}% - 2px)`,
        zIndex: stackOrder(dragging, selected),
      }}
      className={cn(
        "absolute @container flex cursor-default overflow-hidden rounded-md border text-2xs leading-[14px]",
        !selected && unselectedTone(event),
        dragging
          ? "shadow-overlay margin:ring-1 margin:ring-overlay-edge"
          : "motion-safe:transition-[top,height,left,width] duration-feedback ease-drawer",
      )}
    >
      {!isPending(event) && !selected ? (
        <span aria-hidden className="w-[3px] shrink-0 bg-(--event-color)" />
      ) : null}
      <div
        className={cn(
          "@container flex min-w-0 flex-1 px-1 @max-[3rem]:px-px",
          short ? "items-center gap-1.5" : "flex-col pt-[2px]",
        )}
      >
        <EventTitle event={event} height={height} selected={selected} />
        <EventTime startMs={event.startMs} range={range} short={short} selected={selected} />
      </div>
      {event.readOnly ? null : (
        <div
          aria-hidden
          onPointerDown={(e) => onPointerDown(e, event, true)}
          className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize"
        />
      )}
    </div>
  );
}

export function DraftBlock({
  title,
  label,
  startMs,
  endMs,
  dayStart,
  color,
}: {
  title?: string;
  label: string | null;
  startMs: number;
  endMs: number;
  dayStart: number;
  color: string;
}) {
  const { top, height } = blockPosition(dayStart, startMs, endMs, 12);
  return (
    <div
      data-event=""
      data-event-key="draft"
      style={{
        top,
        height,
        background: `color-mix(in srgb, ${color} 16%, transparent)`,
      }}
      className="absolute inset-x-px z-20 flex flex-col overflow-hidden rounded-md px-1.5 pt-[3px] text-2xs leading-[14px] motion-safe:transition-[top,height] duration-feedback ease-drawer"
    >
      {title?.trim() ? <span className="truncate font-medium text-foreground">{title}</span> : null}
      {label ? (
        <span
          className="truncate tabular-nums"
          style={{ color: `color-mix(in srgb, ${color} 45%, var(--color-foreground))` }}
        >
          {label}
        </span>
      ) : null}
    </div>
  );
}

export function NowLine({ now, strong = false }: { now: Date; strong?: boolean }) {
  const top = (minutesOfDay(now) / 60) * HOUR_PX;
  return (
    <div
      aria-hidden
      className={cn("pointer-events-none absolute inset-x-0", strong ? "z-30" : "z-0")}
      style={{ top }}
    >
      <div
        className={cn("-translate-y-1/2 bg-calendar-today", strong ? "h-[2px]" : "h-px opacity-40")}
      />
      {strong ? (
        <span className="absolute left-0 top-0 size-2 -translate-y-1/2 rounded-full bg-calendar-today" />
      ) : null}
    </div>
  );
}

export function AllDayRow({
  days,
  events,
  colorOf,
  selectedKey,
  onSelect,
}: {
  days: Date[];
  events: CalEvent[];
  colorOf: (accountId: string) => string;
  selectedKey: string | null;
  onSelect: (event: CalEvent) => void;
}) {
  const bars = allDayLanes(days, events);
  return (
    <div
      className="grid gap-y-0.5 pt-0.5 pb-1.5 empty:pb-0.5"
      style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}
    >
      {bars.map(({ event, from, to, lane }) => {
        const key = eventKey(event);
        const selected = key === selectedKey;
        return (
          <button
            key={key}
            type="button"
            data-event=""
            data-event-key={key}
            title={event.title}
            onClick={() => onSelect(event)}
            style={{
              ...eventStyle(colorOf(calendarKey(event)), event, selected),
              gridRow: lane + 1,
              gridColumn: `${from + 1} / ${to + 1}`,
            }}
            className={cn(
              "@container mr-px ml-0.5 flex h-5 min-w-0 cursor-default items-center gap-1 overflow-hidden rounded-md border px-1.5 text-left text-2xs font-medium",
              isPending(event) && !selected && "border-dashed",
              !selected && "text-foreground",
            )}
          >
            {!isPending(event) && !selected ? (
              <span aria-hidden className="-ml-1.5 h-full w-[3px] shrink-0 bg-(--event-color)" />
            ) : null}
            <span className="truncate @min-[5rem]:text-xs">{event.title}</span>
          </button>
        );
      })}
    </div>
  );
}

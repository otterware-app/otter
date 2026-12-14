import type { PointerEvent } from "react";
import { minutesOfDay, timeLabel } from "../dates";
import { eventStyle, isPending, rangeLabel } from "../event-style";
import { cn } from "@otter/ui/lib/utils";
import { type CalEvent, calendarKey, eventKey } from "../events";
import { allDayLanes, blockPosition, HOUR_PX } from "./layout";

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
  const short = height < 36;
  const width = col === cols - 1 ? 1 - col / cols : Math.min(1 - col / cols, 1.5 / cols);
  const declined = event.response === "declined";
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
        left: `calc(${(col / cols) * 100}% + 2px)`,
        width: `calc(${width * 100}% - 5px)`,
        zIndex: dragging ? 20 : selected ? 10 : col + 1,
      }}
      className={cn(
        "group/event absolute flex cursor-default overflow-hidden rounded-sm border text-2xs leading-[14px]",
        isPending(event) && !selected && "border-dashed",
        declined && !selected && "opacity-55",
        dragging
          ? "shadow-overlay margin:ring-1 margin:ring-overlay-edge"
          : "transition-[top,height,left,width] duration-150 ease-out",
        !dragging && cols > 1 && "shadow-[0_0_0_1px_var(--canvas)]",
      )}
    >
      {!isPending(event) && !selected ? (
        <span aria-hidden className="w-[3px] shrink-0 bg-(--event-color)" />
      ) : null}
      <div
        className={cn(
          "@container flex min-w-0 flex-1 px-1",
          col < cols - 1 && !selected && !dragging && "max-w-2/3",
          short ? "items-center gap-1.5" : "flex-col pt-[2px]",
        )}
      >
        <span
          className={cn(
            "min-w-0 font-medium",
            short ? "truncate" : "line-clamp-2 shrink-0 wrap-anywhere",
            !short && height < 48 && "@min-[4rem]:line-clamp-1",
            declined && "line-through",
            !selected && "text-foreground",
          )}
        >
          {event.title}
        </span>
        <span
          className={cn(
            "shrink-0 truncate tabular-nums",
            short ? "@max-[7rem]:sr-only" : "@max-[4rem]:sr-only",
            selected
              ? "opacity-80"
              : "text-[color-mix(in_srgb,var(--event-color)_75%,var(--color-foreground))]",
          )}
        >
          <span className={short ? undefined : "@min-[7rem]:hidden"}>
            {timeLabel(new Date(event.startMs))}
          </span>
          {!short ? <span className="@max-[7rem]:hidden">{range}</span> : null}
        </span>
      </div>
      {/* The bottom edge stretches it (where it can be changed). */}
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
      className="absolute left-0.5 right-[3px] z-20 flex flex-col overflow-hidden rounded-sm px-1.5 pt-[3px] text-2xs leading-[14px] transition-[top,height] duration-100 ease-out"
    >
      {title?.trim() ? <span className="truncate font-medium text-foreground">{title}</span> : null}
      {label ? (
        <span
          className="tabular-nums"
          style={{ color: `color-mix(in srgb, ${color} 75%, var(--color-foreground))` }}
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
        <span className="absolute -left-[3px] top-0 h-2.5 w-[3px] -translate-y-1/2 rounded-full bg-calendar-today" />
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
  const { bars, count } = allDayLanes(days, events);
  return (
    <div className="relative" style={{ height: count * 22 + (count ? 6 : 4) }}>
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
              top: lane * 22 + 2,
              left: `calc(${(from / days.length) * 100}% + 2px)`,
              width: `calc(${((to - from) / days.length) * 100}% - 5px)`,
            }}
            className={cn(
              "absolute flex h-5 cursor-default items-center gap-1.5 overflow-hidden rounded-sm border px-1.5 text-left text-2xs font-medium",
              isPending(event) && !selected && "border-dashed",
              !selected && "text-foreground",
            )}
          >
            {!isPending(event) && !selected ? (
              <span aria-hidden className="-ml-1.5 h-full w-[3px] shrink-0 bg-(--event-color)" />
            ) : null}
            <span className="truncate">{event.title}</span>
          </button>
        );
      })}
    </div>
  );
}

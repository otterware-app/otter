import { calendarKey, eventKey, type CalEvent } from "./events";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useCalendar, type DraftEvent } from "./calendar-store";
import type { ListedCalendar } from "./calendars";
import { cn } from "@otter/ui/lib/utils";
import type { CalendarActions } from "./actions";
import { EventDetails } from "./event/event-details";
import { NewEvent } from "./event/new-event";
import { ReadOnlyEvent, TeammateEvent } from "./event/read-only-event";
import { calendarLabel } from "./event/labels";

const WIDTH = 304;
const GAP = 8;

function usePlacement(
  containerRef: RefObject<HTMLElement | null>,
  anchorKey: string,
  panelRef: RefObject<HTMLElement | null>,
) {
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const measure = () => {
      const box = container.getBoundingClientRect();
      const anchor = container
        .querySelector(`[data-event-key="${CSS.escape(anchorKey)}"]`)
        ?.getBoundingClientRect();
      const height = panelRef.current?.offsetHeight ?? 420;
      if (!anchor) {
        setPlace({ left: box.width - WIDTH - 16, top: 16 });
        return;
      }
      const right = anchor.right - box.left + GAP;
      const left =
        right + WIDTH <= box.width - 8 ? right : Math.max(8, anchor.left - box.left - GAP - WIDTH);
      const top = Math.min(
        Math.max(8, anchor.top - box.top - 40),
        Math.max(8, box.height - height - 8),
      );
      setPlace({ left, top });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    if (panelRef.current) observer.observe(panelRef.current);
    container.addEventListener("scroll", measure, true);
    return () => {
      observer.disconnect();
      container.removeEventListener("scroll", measure, true);
    };
  }, [containerRef, anchorKey, panelRef]);
  return place;
}

export function EventPanel({
  containerRef,
  event,
  draft,
  calendars,
  colorOf,
  actions,
}: {
  containerRef: RefObject<HTMLElement | null>;
  event: CalEvent | null;
  draft: DraftEvent | null;
  calendars: ListedCalendar[];
  colorOf: (key: string) => string;
  actions: CalendarActions;
}) {
  const select = useCalendar((s) => s.select);
  const panelRef = useRef<HTMLDivElement>(null);
  const anchorKey = event ? eventKey(event) : "draft";
  const calendarOf = (ref: { accountId: string; calendarId: string }) =>
    calendars.find((c) => c.key === calendarKey(ref));
  const place = usePlacement(containerRef, anchorKey, panelRef);
  const close = () => select(null);
  const [placed, setPlaced] = useState(false);
  useEffect(() => {
    if (!place || placed) return;
    const frame = requestAnimationFrame(() => setPlaced(true));
    return () => cancelAnimationFrame(frame);
  }, [place, placed]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      (document.activeElement as HTMLElement | null)?.blur();
      select(null);
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [select]);

  if (!event && !draft) return null;
  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={event ? event.title : "New event"}
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        width: WIDTH,
        left: place?.left ?? 0,
        top: place?.top ?? 0,
        visibility: place ? "visible" : "hidden",
      }}
      className={cn(
        "dropdown-glass absolute z-40 flex max-h-[calc(100%-16px)] flex-col overflow-y-auto rounded-2xl text-foreground shadow-overlay animate-calendar-fade motion-reduce:animate-none",
        placed && "transition-[left,top] duration-150 ease-out",
      )}
    >
      {event?.teammate ? (
        <TeammateEvent event={event} color={colorOf(calendarKey(event))} onClose={close} />
      ) : event?.readOnly ? (
        <ReadOnlyEvent
          event={event}
          color={colorOf(calendarKey(event))}
          owner={calendarLabel(calendarOf(event)) ?? event.accountId}
          onClose={close}
        />
      ) : event ? (
        <EventDetails
          key={anchorKey}
          event={event}
          color={colorOf(calendarKey(event))}
          calendarName={calendarLabel(calendarOf(event)) ?? event.accountId}
          calendar={calendarOf(event)?.info ?? null}
          actions={actions}
          onClose={close}
        />
      ) : draft ? (
        <NewEvent
          draft={draft}
          calendars={calendars.filter((c) => c.info.writable)}
          colorOf={colorOf}
          actions={actions}
          onClose={close}
        />
      ) : null}
    </div>
  );
}

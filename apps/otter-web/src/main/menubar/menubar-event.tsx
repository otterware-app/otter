import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  AlignLeftIcon,
  ArrowUpRightIcon,
  CalendarIcon,
  ChevronLeftIcon,
  MapPinIcon,
  Trash2Icon,
} from "lucide-react";
import { ScrollArea } from "@otter/ui/components/scroll-area";
import { Button, IconButton } from "@otter/ui/components/button";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import {
  calendarKey,
  eventTimes,
  hasGuests,
  type CalEvent,
  type EventInput,
} from "../calendar/api";
import type { DraftEvent } from "../calendar/calendar-store";
import type { ListedCalendar } from "../calendar/calendars";
import {
  CalendarPicker,
  Divider,
  FIELD,
  ReadOnlyEvent,
  Row,
  TimeRows,
  calendarLabel,
} from "../calendar/event-panel";
import { AddMeetingRow } from "../calendar/meeting";
import { useCalendarPreferences } from "../calendar/preferences";

function Header({
  title,
  onBack,
  children,
}: {
  title: string;
  onBack: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="flex h-10 shrink-0 items-center gap-0.5 px-2">
      <HintTooltip label="Back" hint="Esc">
        <IconButton label="Back" onClick={onBack}>
          <ChevronLeftIcon />
        </IconButton>
      </HintTooltip>
      <span className="flex-1 pl-1 text-body text-muted-foreground">{title}</span>
      {children}
    </div>
  );
}

export function EventDetail({
  event,
  color,
  calendar,
  onBack,
  onOpenInApp,
  onDelete,
}: {
  event: CalEvent;
  color: string;
  calendar: ListedCalendar | undefined;
  onBack: () => void;
  onOpenInApp: () => void;
  onDelete: (notify: boolean) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const mine = !event.organizer || event.organizer.toLowerCase() === event.accountId.toLowerCase();
  const notify = hasGuests(event) && mine;
  const editable = !event.readOnly && !event.teammate;
  return (
    <div className="flex flex-col">
      <ScrollArea viewportClassName="max-h-[520px]">
        <ReadOnlyEvent
          event={event}
          color={color}
          owner={calendarLabel(calendar) ?? event.accountId}
          onClose={onBack}
          guests
          header={
            <Header title={event.recurring ? "Event · repeats" : "Event"} onBack={onBack}>
              <HintTooltip label="Open in Otter">
                <IconButton label="Open in Otter" onClick={onOpenInApp}>
                  <ArrowUpRightIcon />
                </IconButton>
              </HintTooltip>
              {editable ? (
                <HintTooltip label="Delete event">
                  <IconButton label="Delete event" onClick={() => setConfirming(true)}>
                    <Trash2Icon />
                  </IconButton>
                </HintTooltip>
              ) : null}
            </Header>
          }
        />
      </ScrollArea>
      {confirming ? (
        <div className="flex flex-col gap-2 border-t border-border/60 px-4 py-2.5">
          <span className="text-body">
            Delete this event?
            {notify ? (
              <span className="text-muted-foreground"> Its guests will be told.</span>
            ) : null}
          </span>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button size="sm" variant="destructive" autoFocus onClick={() => onDelete(notify)}>
              Delete event
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function NewEventForm({
  initial,
  calendars,
  colorOf,
  onCancel,
  onCreate,
}: {
  initial: DraftEvent;
  calendars: ListedCalendar[];
  colorOf: (key: string) => string;
  onCancel: () => void;
  onCreate: (ref: { accountId: string; calendarId: string }, input: EventInput) => Promise<void>;
}) {
  const [draft, setDraft] = useState(initial);
  const [location, setLocation] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [meetingChoice, setMeetingChoice] = useState<boolean | null>(null);
  const { meetingsByDefault } = useCalendarPreferences();
  const titleRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => titleRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  const target = calendars.find((c) => c.key === calendarKey(draft));
  const meetings = target?.info.meetings ?? null;
  const meeting =
    meetings !== null && (meetingChoice ?? meetingsByDefault.includes(draft.accountId));
  const create = async () => {
    if (saving) return;
    setSaving(true);
    await onCreate(draft, {
      title: draft.title?.trim() || "(no title)",
      ...eventTimes(draft.startMs, draft.endMs, draft.allDay),
      ...(location.trim() ? { location: location.trim() } : {}),
      ...(notes.trim() ? { description: notes.trim() } : {}),
      ...(meeting ? { videoCall: true } : {}),
    });
    setSaving(false);
  };
  const enter = (e: ReactKeyboardEvent) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void create();
    }
  };
  return (
    <div className="flex flex-col">
      <Header title="New event" onBack={onCancel} />
      <div className="px-4 pb-2">
        <input
          ref={titleRef}
          value={draft.title ?? ""}
          placeholder="Event title"
          aria-label="Title"
          onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          onKeyDown={enter}
          className="h-9 w-full rounded-lg bg-foreground/[0.05] px-3 text-sm font-medium text-foreground outline-none placeholder:font-normal placeholder:text-placeholder focus:bg-foreground/[0.07]"
        />
      </div>
      <Divider />
      <TimeRows
        startMs={draft.startMs}
        endMs={draft.endMs}
        allDay={draft.allDay}
        onChange={(startMs, endMs, allDay) => setDraft({ ...draft, startMs, endMs, allDay })}
      />
      {meetings ? (
        <AddMeetingRow service={meetings} added={meeting} onChange={setMeetingChoice} />
      ) : null}
      <Row icon={<MapPinIcon />}>
        <input
          value={location}
          placeholder="Location"
          aria-label="Location"
          onChange={(e) => setLocation(e.target.value)}
          onKeyDown={enter}
          className={FIELD}
        />
      </Row>
      <Row icon={<AlignLeftIcon />}>
        <textarea
          value={notes}
          placeholder="Notes"
          aria-label="Notes"
          rows={1}
          onChange={(e) => setNotes(e.target.value)}
          className={cn(FIELD, "max-h-32 resize-none leading-5 [field-sizing:content]")}
        />
      </Row>
      <Divider />
      <Row icon={<CalendarIcon />}>
        <CalendarPicker
          value={draft}
          calendars={calendars}
          colorOf={colorOf}
          onPick={(c) => setDraft({ ...draft, accountId: c.account.id, calendarId: c.info.id })}
        />
      </Row>
      <div className="flex justify-end gap-2 px-4 pb-3 pt-2">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" size="sm" disabled={saving} onClick={() => void create()}>
          Create event
        </Button>
      </div>
    </div>
  );
}

import type { CalEvent } from "../events";
import { AlignLeftIcon, ArrowRightIcon, ClockIcon, MapPinIcon } from "lucide-react";
import { useCalendar } from "../calendar-store";
import { durationLabel, startOfDay, timeLabel } from "../dates";
import { MeetingRow } from "../meeting";
import { useCalendarPreferences } from "../preferences";
import { Header, Divider, Row } from "./fields";
import { dayLabel, plainText } from "./labels";

export function TeammateEvent({
  event,
  color,
  onClose,
}: {
  event: CalEvent;
  color: string;
  onClose: () => void;
}) {
  const looking = useCalendar((s) => s.team);
  const name = [...useCalendarPreferences().teams.flatMap((t) => t.members), ...looking].find(
    (t) => t.email.toLowerCase() === event.teammate?.toLowerCase(),
  )?.name;
  return (
    <ReadOnlyEvent
      event={event}
      color={color}
      owner={name ?? event.teammate ?? ""}
      note="Busy"
      onClose={onClose}
    />
  );
}

export function ReadOnlyEvent({
  event,
  color,
  owner,
  note,
  onClose,
}: {
  event: CalEvent;
  color: string;
  owner: string;
  note?: string;
  onClose: () => void;
}) {
  const lastDay = event.endMs - 1;
  const sameDay =
    startOfDay(new Date(event.startMs)).getTime() === startOfDay(new Date(lastDay)).getTime();
  return (
    <>
      <Header title="Event" onClose={onClose} />
      <div className="px-4 pb-2 text-md font-medium font-reading">{event.title}</div>
      <Divider />
      <Row icon={<ClockIcon />} className="py-1.5">
        {event.allDay ? null : (
          <div className="flex h-7 items-center gap-2.5 text-body tabular-nums">
            <span>{timeLabel(new Date(event.startMs))}</span>
            <ArrowRightIcon className="size-3.5 text-muted-foreground" />
            <span>{timeLabel(new Date(event.endMs))}</span>
            <span className="text-muted-foreground">
              {durationLabel(event.endMs - event.startMs)}
            </span>
          </div>
        )}
        <div className="flex h-7 items-center gap-2.5 text-body">
          <span>{dayLabel(event.startMs)}</span>
          {sameDay ? null : (
            <>
              <ArrowRightIcon className="size-3.5 text-muted-foreground" />
              <span>{dayLabel(lastDay)}</span>
            </>
          )}
          {event.allDay ? <span className="text-muted-foreground">All day</span> : null}
        </div>
      </Row>
      {event.meetingLink ? <MeetingRow link={event.meetingLink} /> : null}
      {event.location ? (
        <Row icon={<MapPinIcon />}>
          <span className="flex min-h-6 items-center text-body">{event.location}</span>
        </Row>
      ) : null}
      {event.description ? (
        <Row icon={<AlignLeftIcon />}>
          <p className="whitespace-pre-wrap py-0.5 text-body leading-5 text-foreground">
            {plainText(event.description)}
          </p>
        </Row>
      ) : null}
      <Divider />
      <Row
        icon={<span className="size-3 rounded-sm" style={{ background: color }} />}
        className="mb-2"
      >
        <span className="flex h-6 items-center truncate text-body">
          {owner}
          {note ? <span className="ml-3 text-muted-foreground">{note}</span> : null}
        </span>
      </Row>
    </>
  );
}

import { isOrganizer, hasGuests, eventTimes, type CalEvent } from "../events";
import type { CalendarInfo, EventInput, RsvpResponse } from "@otter/contracts/calendar";
import { useState } from "react";
import { AlignLeftIcon, ExternalLinkIcon, MapPinIcon, RepeatIcon, Trash2Icon } from "lucide-react";
import { meetingProvider } from "@otter/contracts";
import { AddMeetingRow, MeetingRow } from "../meeting";
import { RemindersRow } from "../reminders";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { IconButton } from "@otter/ui/components/button";
import type { CalendarActions } from "../actions";
import { Header, Divider, Row, CommitInput } from "./fields";
import { Rsvp } from "../rsvp";
import { Attendees, SeriesResponseDialog } from "./attendees";
import { TimeRows } from "./time-rows";
import { plainText } from "./labels";

export function EventDetails({
  event,
  color,
  calendarName,
  calendar,
  actions,
  onClose,
}: {
  event: CalEvent;
  color: string;
  calendarName: string;
  calendar: CalendarInfo | null;
  actions: CalendarActions;
  onClose: () => void;
}) {
  const meetings = calendar?.meetings ?? null;
  const notify = hasGuests(event);
  const mine = isOrganizer(event);
  const update = (patch: EventInput) => actions.update(event, patch, notify);
  const [asking, setAsking] = useState<RsvpResponse | null>(null);
  return (
    <>
      <SeriesResponseDialog
        open={asking !== null}
        onClose={() => setAsking(null)}
        onSave={(allEvents, comment) => {
          if (asking) actions.respond(event, asking, { allEvents, comment });
        }}
      />
      <Header title={event.recurring ? "Event · repeats" : "Event"} onClose={onClose}>
        {event.htmlLink ? (
          <HintTooltip label="Open in your calendar">
            <IconButton
              label="Open in your calendar"
              onClick={() => window.open(event.htmlLink!, "_blank")}
            >
              <ExternalLinkIcon />
            </IconButton>
          </HintTooltip>
        ) : null}
        <HintTooltip label="Delete event">
          <IconButton
            label="Delete event"
            onClick={() => {
              actions.remove(event, notify && mine);
              onClose();
            }}
          >
            <Trash2Icon />
          </IconButton>
        </HintTooltip>
      </Header>
      <div className="px-4 pb-2">
        <CommitInput
          value={event.title}
          placeholder="Title"
          onCommit={(title) => update({ title: title || "(no title)" })}
          className="text-md font-medium"
        />
      </div>
      <Divider />
      <TimeRows
        startMs={event.startMs}
        endMs={event.endMs}
        allDay={event.allDay}
        onChange={(start, end, allDay) => update({ ...eventTimes(start, end, allDay), allDay })}
      />
      {event.recurring ? (
        <Row icon={<RepeatIcon />}>
          <span className="flex h-6 items-center text-body text-muted-foreground">
            Repeats · changes apply to this one
          </span>
        </Row>
      ) : null}
      {event.meetingLink ? (
        <MeetingRow
          link={event.meetingLink}
          // Google lets its Meet come off; Outlook keeps a Teams meeting once it's made.
          onRemove={
            mine && meetings === "googleMeet" && meetingProvider(event.meetingLink) === "googleMeet"
              ? () => update({ videoCall: false })
              : undefined
          }
        />
      ) : mine && meetings ? (
        <AddMeetingRow
          service={meetings}
          added={false}
          onChange={() => update({ videoCall: true })}
        />
      ) : null}
      <Row icon={<MapPinIcon />}>
        <CommitInput
          value={event.location ?? ""}
          placeholder="Location"
          onCommit={(location) => update({ location })}
        />
      </Row>
      {calendar?.owned ? (
        <RemindersRow
          event={event}
          calendar={calendar}
          // Your own notifications: the guests aren't told.
          onChange={(reminders) => actions.update(event, { reminders }, false)}
        />
      ) : null}
      <Attendees event={event} />
      {event.response && !mine ? (
        <Rsvp
          className="mx-4 mb-2 mt-1 w-auto"
          value={event.response}
          onChange={(r) => (event.recurring ? setAsking(r) : actions.respond(event, r))}
        />
      ) : null}
      <Divider />
      <Row icon={<AlignLeftIcon />}>
        <CommitInput
          value={plainText(event.description ?? "")}
          placeholder="Description"
          multiline
          onCommit={(description) => update({ description })}
        />
      </Row>
      <Divider />
      <Row
        icon={<span className="size-3 rounded-sm" style={{ background: color }} />}
        className="mb-2"
      >
        <span className="flex h-6 items-center truncate text-body">{calendarName}</span>
      </Row>
    </>
  );
}

import { calendarKey, eventTimes } from "../events";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { CalendarIcon, MapPinIcon, UsersIcon } from "lucide-react";
import { getAccountDisplayName } from "@otter/client/account-style";
import { useCalendar, type DraftEvent } from "../calendar-store";
import type { ListedCalendar } from "../calendars";
import { AddMeetingRow } from "../meeting";
import { useCalendarPreferences } from "../preferences";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { Button } from "@otter/ui/components/button";
import type { CalendarActions } from "../actions";
import { Header, Divider, Row, EVENT_ACTION, FIELD } from "./fields";
import { TimeRows } from "./time-rows";
import { calendarLabel } from "./labels";

export function NewEvent({
  draft,
  calendars,
  colorOf,
  actions,
  onClose,
}: {
  draft: DraftEvent;
  calendars: ListedCalendar[];
  colorOf: (key: string) => string;
  actions: CalendarActions;
  onClose: () => void;
}) {
  const { title = "", location = "", guests = "", meetingChoice } = draft;
  const onChange = useCalendar((s) => s.setDraft);
  const created = useCalendar((s) => s.created);
  const titleRef = useRef<HTMLInputElement>(null);
  // After the click that drew it has settled, so the click doesn't take focus back.
  useEffect(() => {
    const frame = requestAnimationFrame(() => titleRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  const [saving, setSaving] = useState(false);
  const target = calendars.find((c) => c.key === calendarKey(draft));
  const { meetingsByDefault } = useCalendarPreferences();
  const meetings = target?.info.meetings ?? null;
  const meeting =
    meetings !== null && (meetingChoice ?? meetingsByDefault.includes(draft.accountId));
  const create = async () => {
    if (saving || !target) return;
    setSaving(true);
    const attendees = guests
      .split(/[\s,;]+/)
      .map((g) => g.trim())
      .filter((g) => g.includes("@"));
    const made = await actions.create(
      draft,
      {
        title: title.trim() || "(no title)",
        ...eventTimes(draft.startMs, draft.endMs, draft.allDay),
        ...(location.trim() ? { location: location.trim() } : {}),
        ...(attendees.length ? { attendees } : {}),
        ...(draft.repeat ? { repeat: draft.repeat } : {}),
        ...(meeting ? { videoCall: true } : {}),
      },
      attendees.length > 0,
    );
    setSaving(false);
    if (made) created(draft, made);
  };
  const enter = (e: ReactKeyboardEvent) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void create();
    }
  };
  return (
    <>
      <Header title="New event" onClose={onClose} />
      <div className="px-4 pb-2">
        <input
          ref={titleRef}
          value={title}
          placeholder="Event title"
          onChange={(e) => onChange({ ...draft, title: e.target.value })}
          onKeyDown={enter}
          className="h-9 w-full rounded-lg bg-accent-surface px-3 text-sm font-medium text-foreground outline-none placeholder:font-normal placeholder:text-placeholder focus:bg-row-highlight"
        />
      </div>
      <Divider />
      <TimeRows
        startMs={draft.startMs}
        endMs={draft.endMs}
        allDay={draft.allDay}
        onChange={(startMs, endMs, allDay) => onChange({ ...draft, startMs, endMs, allDay })}
        repeat={draft.repeat ?? null}
        onRepeat={(repeat) => onChange({ ...draft, repeat: repeat ?? undefined })}
      />
      {meetings ? (
        <AddMeetingRow
          service={meetings}
          added={meeting}
          onChange={(meetingChoice) => onChange({ ...draft, meetingChoice })}
        />
      ) : null}
      <Row icon={<MapPinIcon />}>
        <input
          value={location}
          placeholder="Location"
          onChange={(e) => onChange({ ...draft, location: e.target.value })}
          onKeyDown={enter}
          className={FIELD}
        />
      </Row>
      <Row icon={<UsersIcon />}>
        <input
          value={guests}
          placeholder="Participants"
          onChange={(e) => onChange({ ...draft, guests: e.target.value })}
          onKeyDown={enter}
          className={FIELD}
        />
      </Row>
      <Divider />
      <Row icon={<CalendarIcon />}>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button variant="ghost" size="xs" className={`${EVENT_ACTION} max-w-full gap-2`} />
            }
          >
            <span
              className="size-3 shrink-0 rounded-sm"
              style={{ background: colorOf(calendarKey(draft)) }}
            />
            <span className="truncate">{calendarLabel(target) ?? draft.accountId}</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuRadioGroup
              value={calendarKey(draft)}
              onValueChange={(key) => {
                const calendar = calendars.find((c) => c.key === key);
                if (calendar) {
                  onChange({
                    ...draft,
                    accountId: calendar.account.id,
                    calendarId: calendar.info.id,
                  });
                }
              }}
            >
              {[...new Set(calendars.map((c) => c.account.id))].map((accountId) => {
                const group = calendars.filter((c) => c.account.id === accountId);
                return (
                  <div key={accountId}>
                    <DropdownMenuLabel>
                      {getAccountDisplayName(group[0]!.account)}
                    </DropdownMenuLabel>
                    {group.map((c) => (
                      <DropdownMenuRadioItem key={c.key} value={c.key}>
                        <span className="flex items-center gap-2">
                          <span
                            className="size-3 shrink-0 rounded-sm"
                            style={{ background: colorOf(c.key) }}
                          />
                          <span className="truncate">
                            {c.info.primary ? getAccountDisplayName(c.account) : c.info.name}
                          </span>
                        </span>
                      </DropdownMenuRadioItem>
                    ))}
                  </div>
                );
              })}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </Row>
      <div className="flex justify-end gap-2 px-4 pb-3 pt-2">
        <Button
          variant="primary"
          size="sm"
          disabled={saving || !target}
          onClick={() => void create()}
        >
          Create event
        </Button>
      </div>
    </>
  );
}

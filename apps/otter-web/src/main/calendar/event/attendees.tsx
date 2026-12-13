import type { CalEvent } from "../events";
import type { RsvpResponse } from "@otter/contracts/calendar";
import { useState } from "react";
import { Dialog } from "@otter/ui/components/dialog";
import { UsersIcon } from "lucide-react";
import { cn } from "@otter/ui/lib/utils";
import { Divider, Row } from "./fields";
import { initials } from "../teams";

const RESPONSE_DOT: Record<string, string> = {
  accepted: "bg-success",
  declined: "bg-destructive",
  tentative: "bg-warning",
  needsAction: "bg-muted-foreground/40",
};

export function Attendees({ event }: { event: CalEvent }) {
  if (event.attendees.length === 0) return null;
  const yes = event.attendees.filter((a) => a.response === "accepted").length;
  const me = event.accountId.toLowerCase();
  return (
    <>
      <Divider />
      <Row icon={<UsersIcon />}>
        <div className="flex h-6 items-baseline gap-2 text-body">
          <span>
            {event.attendees.length} {event.attendees.length === 1 ? "guest" : "guests"}
          </span>
          <span className="text-xs text-muted-foreground">{yes} yes</span>
        </div>
      </Row>
      <div className="flex flex-col pb-1">
        {event.attendees.map((a) => {
          const name = a.name || a.email;
          const isMe = a.email.toLowerCase() === me;
          return (
            <div key={a.email} className="flex h-8 items-center gap-3 px-4" title={a.email}>
              <span className="relative flex size-5 shrink-0 items-center justify-center rounded-full bg-foreground/[0.08] text-4xs font-medium text-muted-foreground">
                {initials(name)}
                <span
                  aria-label={a.response}
                  className={cn(
                    "absolute -bottom-px -right-px size-2 rounded-full ring-2 ring-popover",
                    RESPONSE_DOT[a.response],
                  )}
                />
              </span>
              <span className="min-w-0 flex-1 truncate text-body">
                {isMe ? `${name} (you)` : name}
              </span>
              {event.organizer?.toLowerCase() === a.email.toLowerCase() ? (
                <span className="shrink-0 text-xs text-muted-foreground">Organizer</span>
              ) : null}
            </div>
          );
        })}
      </div>
    </>
  );
}

export function Rsvp({
  value,
  onChange,
}: {
  value: RsvpResponse | "needsAction";
  onChange: (r: RsvpResponse) => void;
}) {
  const options: [RsvpResponse, string][] = [
    ["accepted", "Yes"],
    ["declined", "No"],
    ["tentative", "Maybe"],
  ];
  return (
    <div className="mx-4 mb-2 mt-1 flex rounded-lg bg-foreground/[0.05] p-0.5">
      {options.map(([response, label]) => (
        <button
          key={response}
          type="button"
          onClick={() => onChange(response)}
          className={cn(
            "h-7 flex-1 cursor-pointer rounded-md text-body outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
            value === response
              ? "bg-canvas font-medium text-foreground shadow-[0_1px_2px_rgb(0_0_0/12%)] dark:bg-foreground/[0.12] margin:shadow-none"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function SeriesResponseDialog({
  open,
  onClose,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  onSave: (allEvents: boolean, comment: string) => void;
}) {
  const [allEvents, setAllEvents] = useState(false);
  const [note, setNote] = useState("");
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setAllEvents(false);
      setNote("");
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      size="small"
      title="Save response status for repeat event"
      confirmLabel="Save response"
      onConfirm={() => onSave(allEvents, note.trim())}
    >
      <div className="flex flex-col gap-1" role="radiogroup">
        {(
          [
            [false, "This event"],
            [true, "All events"],
          ] as const
        ).map(([value, label]) => (
          <label
            key={String(value)}
            className="flex h-8 cursor-pointer items-center gap-3 text-body"
          >
            <input
              type="radio"
              name="series-response"
              checked={allEvents === value}
              onChange={() => setAllEvents(value)}
              className="size-4 accent-primary"
            />
            {label}
          </label>
        ))}
      </div>
      <input
        value={note}
        placeholder="Leave a note (optional)"
        aria-label="Note for the organizer"
        onChange={(e) => setNote(e.target.value)}
        className="h-9 w-full rounded-lg border border-border/70 bg-transparent px-3 text-body outline-none placeholder:text-placeholder focus-visible:border-focus-ring/60"
      />
    </Dialog>
  );
}

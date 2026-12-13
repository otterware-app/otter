import type { CalEvent } from "./events";
import type { CalendarInfo } from "@otter/contracts/calendar";
import { BellIcon, XIcon } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { IconButton } from "@otter/ui/components/button";
import { timeLabel } from "./dates";

const TIMED = [0, 5, 10, 15, 30, 60, 120, 1440];
/** An all-day event's are before its midnight: 900 is the day before at 9:00. */
const ALL_DAY = [900, 2340, 9540];

const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

export function reminderLabel(minutes: number, allDay: boolean): string {
  if (allDay) {
    const days = Math.ceil(minutes / 1440);
    if (days === 0) return "On the day";
    const at = timeLabel(new Date(2000, 0, 1, 0, days * 1440 - minutes));
    return `${count(days, "day")} before at ${at}`;
  }
  if (minutes === 0) return "At start";
  if (minutes % 10080 === 0) return `${count(minutes / 10080, "week")} before`;
  if (minutes % 1440 === 0) return `${count(minutes / 1440, "day")} before`;
  if (minutes % 60 === 0) return `${count(minutes / 60, "hour")} before`;
  return `${count(minutes, "minute")} before`;
}

/** What the event notifies, as Google Calendar or Outlook keeps it; changing one makes its own list. */
export function RemindersRow({
  event,
  calendar,
  onChange,
}: {
  event: CalEvent;
  calendar: CalendarInfo;
  onChange: (minutes: number[]) => void;
}) {
  // Google doesn't say an all-day event's default notifications.
  const current = event.reminders ?? (event.allDay ? [] : (calendar.reminders ?? []));
  const single = calendar.reminderLimit === 1;
  const options = (event.allDay ? ALL_DAY : TIMED).filter((m) => !current.includes(m));
  const set = (next: number[]) => onChange([...new Set(next)].sort((a, b) => a - b));
  return (
    <div className="flex min-h-8 items-start gap-3 px-4 py-1">
      <span className="flex h-6 w-4 shrink-0 items-center justify-center text-muted-foreground [&>svg]:size-[15px]">
        <BellIcon />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        {current.map((minutes) => (
          <div key={minutes} className="group/reminder flex h-6 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-body">
              {reminderLabel(minutes, event.allDay)}
            </span>
            <IconButton
              label="Remove notification"
              size="icon-xs"
              className="opacity-0 group-hover/reminder:opacity-100 focus-visible:opacity-100"
              onClick={() => set(current.filter((m) => m !== minutes))}
            >
              <XIcon />
            </IconButton>
          </div>
        ))}
        {single || current.length < calendar.reminderLimit ? (
          <DropdownMenu>
            <DropdownMenuTrigger className="-mx-1.5 flex h-6 min-w-0 cursor-pointer items-center rounded-md px-1.5 text-left text-body text-muted-foreground outline-none hover:bg-foreground/[0.04] hover:text-foreground focus-visible:bg-foreground/[0.04]">
              {single && current.length > 0 ? "Change notification" : "Add notification"}
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              {options.map((minutes) => (
                <DropdownMenuItem
                  key={minutes}
                  onClick={() => set(single ? [minutes] : [...current, minutes])}
                >
                  {reminderLabel(minutes, event.allDay)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    </div>
  );
}

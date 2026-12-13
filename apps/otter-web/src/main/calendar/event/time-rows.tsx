import type { Repeat } from "@otter/contracts/calendar";
import { ArrowRightIcon, CheckIcon, ClockIcon, RepeatIcon } from "lucide-react";
import {
  addDays,
  daysBetween,
  atMinute,
  HOUR,
  dayKey,
  durationLabel,
  startOfDay,
  timeLabel,
} from "../dates";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { cn } from "@otter/ui/lib/utils";
import { Row } from "./fields";
import { dayLabel } from "./labels";

const pad = (n: number) => String(n).padStart(2, "0");
const timeValue = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const withTime = (ms: number, value: string) => {
  const [h, m] = value.split(":").map(Number);
  return atMinute(new Date(ms), h * 60 + m);
};
const withDate = (ms: number, value: string) => {
  const [y, mo, d] = value.split("-").map(Number);
  const next = new Date(ms);
  next.setFullYear(y, mo - 1, d);
  return next.getTime();
};

function repeatLabel(repeat: Repeat, startMs: number): string {
  const d = new Date(startMs);
  switch (repeat) {
    case "daily":
      return "Every day";
    case "weekdays":
      return "Every weekday";
    case "weekly":
      return `Weekly on ${d.toLocaleDateString(undefined, { weekday: "long" })}`;
    case "monthly":
      return `Monthly on day ${d.getDate()}`;
    case "yearly":
      return `Yearly on ${d.toLocaleDateString(undefined, { month: "long", day: "numeric" })}`;
  }
}

function Pick({
  type,
  value,
  label,
  text,
  onPick,
}: {
  type: "time" | "date";
  value: string;
  label: string;
  text: string;
  onPick: (value: string) => void;
}) {
  return (
    <label className="relative -mx-1.5 inline-flex h-7 cursor-pointer items-center whitespace-nowrap rounded-md px-1.5 text-body tabular-nums text-foreground hover:bg-foreground/[0.05]">
      {text}
      <input
        type={type}
        aria-label={label}
        className="absolute inset-0 cursor-pointer opacity-0 [color-scheme:light] dark:[color-scheme:dark]"
        value={value}
        onClick={(e) => e.currentTarget.showPicker?.()}
        onChange={(e) => {
          if (e.target.value) onPick(e.target.value);
        }}
      />
    </label>
  );
}

export function TimeRows({
  startMs,
  endMs,
  allDay,
  onChange,
  repeat,
  onRepeat,
}: {
  startMs: number;
  endMs: number;
  allDay: boolean;
  onChange: (startMs: number, endMs: number, allDay: boolean) => void;
  repeat?: Repeat | null;
  onRepeat?: (repeat: Repeat | null) => void;
}) {
  const length = endMs - startMs;
  // All-day events end the day after their last.
  const lastDay = allDay ? addDays(new Date(endMs), -1).getTime() : endMs;
  const toggleAllDay = () => {
    if (allDay) {
      const start = atMinute(new Date(startMs), 9 * 60);
      onChange(start, start + HOUR, false);
    } else {
      const start = startOfDay(new Date(startMs)).getTime();
      onChange(start, addDays(startOfDay(new Date(endMs - 1)), 1).getTime(), true);
    }
  };
  return (
    <Row icon={<ClockIcon />} className="py-1.5">
      <div className="grid grid-cols-[auto_auto_auto_1fr] items-center gap-x-2.5">
        {allDay ? null : (
          <>
            <Pick
              type="time"
              label="Starts"
              value={timeValue(startMs)}
              text={timeLabel(new Date(startMs))}
              onPick={(v) => {
                const start = withTime(startMs, v);
                onChange(start, start + length, false);
              }}
            />
            <ArrowRightIcon className="size-3.5 text-muted-foreground" />
            <Pick
              type="time"
              label="Ends"
              value={timeValue(endMs)}
              text={timeLabel(new Date(endMs))}
              onPick={(v) => {
                let end = withTime(endMs, v);
                if (end <= startMs) end = addDays(new Date(end), 1).getTime();
                onChange(startMs, end, false);
              }}
            />
            <span className="truncate text-body text-muted-foreground">
              {durationLabel(length)}
            </span>
          </>
        )}
        <Pick
          type="date"
          label="Starts on"
          value={dayKey(new Date(startMs))}
          text={dayLabel(startMs)}
          onPick={(v) => {
            const start = withDate(startMs, v);
            const end = allDay
              ? addDays(new Date(start), daysBetween(new Date(startMs), new Date(endMs))).getTime()
              : start + length;
            onChange(start, end, allDay);
          }}
        />
        {allDay ? <ArrowRightIcon className="size-3.5 text-muted-foreground" /> : <span />}
        <Pick
          type="date"
          label="Ends on"
          value={dayKey(new Date(lastDay))}
          text={dayLabel(lastDay)}
          onPick={(v) => {
            const picked = withDate(lastDay, v);
            const end = allDay ? addDays(new Date(picked), 1).getTime() : picked;
            if (end > startMs) onChange(startMs, end, allDay);
          }}
        />
        <span />
      </div>
      <div className="mt-0.5 flex items-center gap-3">
        <button
          type="button"
          aria-pressed={allDay}
          onClick={toggleAllDay}
          className={cn(
            "-mx-1.5 h-7 cursor-pointer rounded-md px-1.5 text-body outline-none hover:bg-foreground/[0.05]",
            allDay ? "text-foreground" : "text-muted-foreground",
          )}
        >
          All-day
        </button>
        {onRepeat ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(
                "flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-body outline-none hover:bg-foreground/[0.05]",
                repeat ? "text-foreground" : "text-muted-foreground",
              )}
            >
              <RepeatIcon className="size-3.5 shrink-0" />
              <span className="truncate">{repeat ? repeatLabel(repeat, startMs) : "Repeat"}</span>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              {([null, "daily", "weekdays", "weekly", "monthly", "yearly"] as const).map(
                (option) => (
                  <DropdownMenuItem
                    key={option ?? "none"}
                    icon={option === (repeat ?? null) ? <CheckIcon /> : <span className="size-4" />}
                    onClick={() => onRepeat(option)}
                  >
                    {option ? repeatLabel(option, startMs) : "Does not repeat"}
                  </DropdownMenuItem>
                ),
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    </Row>
  );
}

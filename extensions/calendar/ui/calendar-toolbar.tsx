import type { ReactNode } from "react";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { AllowAccessButton } from "@otter/otter-web/extension-kit/settings/allow-access";
import { getAccountDisplayName } from "@otter/client/account-style";
import type { MailAccount } from "@otter/contracts/mail-model";
import { useCalendar } from "./calendar-store";
import { useCalendarPreferences } from "./preferences";
import {
  addDays,
  monthTitle,
  stepDays,
  weekNumber,
  type CalendarMode,
  type CalendarRange,
  CALENDAR_MODES,
} from "./dates";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { TitleBar } from "@otter/ui/components/title-bar";
import { ShortcutText } from "@otter/otter-web/extension-kit/keybindings/store";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { Button, IconButton } from "@otter/ui/components/button";

export function CalendarToolbar({
  range,
  titleLeading,
  titleTrailing,
  onMode,
  go,
  failed,
  needsAccess,
}: {
  range: CalendarRange;
  titleLeading?: ReactNode;
  titleTrailing?: ReactNode;
  onMode: (mode: CalendarMode) => void;
  go: (by: number) => void;
  failed: string[];
  needsAccess: MailAccount[];
}) {
  const { mode } = range;
  const modeLabel = CALENDAR_MODES.find((m) => m.mode === mode)!.label;
  const goToday = () => useCalendar.getState().goTo(new Date());
  return (
    <TitleBar leading={titleLeading} trailing={titleTrailing}>
      <CalendarTitle range={range} />
      {failed.length ? (
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          Couldn&apos;t load {failed.join(", ")}
        </span>
      ) : null}
      {needsAccess.length ? <AllowCalendarAccess accounts={needsAccess} /> : null}
      <span className="min-w-0 flex-1" />
      <div className="no-drag toolbar-group">
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className="gap-1" />}>
            {modeLabel}
            <ChevronDownIcon className="size-3.5 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-36">
            <DropdownMenuRadioGroup value={mode} onValueChange={onMode}>
              {CALENDAR_MODES.map((m) => (
                <DropdownMenuRadioItem key={m.mode} value={m.mode}>
                  {m.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="no-drag toolbar-group">
        <Button size="sm" variant="ghost" onClick={goToday}>
          Today
        </Button>
        <HintTooltip label="Previous" hint={<ShortcutText command="calendar.previous" />}>
          <IconButton label="Previous" onClick={() => go(-1)}>
            <ChevronLeftIcon />
          </IconButton>
        </HintTooltip>
        <HintTooltip label="Next" hint={<ShortcutText command="calendar.next" />}>
          <IconButton label="Next" onClick={() => go(1)}>
            <ChevronRightIcon />
          </IconButton>
        </HintTooltip>
      </div>
    </TitleBar>
  );
}

function CalendarTitle({ range }: { range: CalendarRange }) {
  const { mode, date, days, weekends, firstWeekday } = range;
  const { showWeekNumbers } = useCalendarPreferences();
  const shown = days[0];
  const visibleCount = days.length;
  const peek = useCalendar((s) => s.peek);
  const first = peek ?? shown;
  const weekBadge = (() => {
    if (!showWeekNumbers || mode === "month") return null;
    const from = weekNumber(first, firstWeekday);
    const to =
      mode === "week"
        ? weekNumber(stepDays(first, visibleCount - 1, weekends), firstWeekday)
        : from;
    return (
      <span className="rounded-pill bg-accent-surface px-1.5 py-0.5 text-2xs font-medium tabular-nums text-muted-foreground">
        {from === to ? `W${from}` : `W${from}–W${to}`}
      </span>
    );
  })();
  if (mode === "day")
    return (
      <h1 className="flex shrink-0 items-center gap-workspace text-sm font-semibold text-foreground font-reading">
        <span>
          {first.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })}
          <span className="ml-(--workspace-gap) font-normal text-muted-foreground">
            {first.toLocaleDateString(undefined, { weekday: "long" })}
          </span>
        </span>
        {weekBadge}
      </h1>
    );
  const middle = mode === "week" ? addDays(first, 3) : date;
  return (
    <h1 className="flex shrink-0 items-center gap-workspace text-sm font-semibold text-foreground">
      <span>{monthTitle(middle)}</span>
      {weekBadge}
    </h1>
  );
}

function AllowCalendarAccess({ accounts }: { accounts: MailAccount[] }) {
  const names = accounts.map(getAccountDisplayName);
  return (
    <span className="flex min-w-0 items-center gap-workspace text-xs text-muted-foreground">
      <span className="min-w-0 truncate">
        {accounts.length === 1
          ? `${names[0]} needs your permission to show all its calendars`
          : `${names.join(", ")} need your permission to show all their calendars`}
      </span>
      {accounts.map((account) => (
        <AllowAccessButton
          key={account.id}
          account={account}
          label={accounts.length === 1 ? "Allow access" : `Allow ${getAccountDisplayName(account)}`}
          className="h-6 px-2 text-xs"
        />
      ))}
    </span>
  );
}

import { BookmarkPlusIcon, XIcon } from "lucide-react";
import { useCalendar } from "../calendar-store";
import type { Person } from "../calendars";
import { ShortcutText } from "@otter/otter-web/extension-kit/keybindings/store";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { initials } from "../teams";

/** Who ⌘P is showing for now: gone with Esc, or kept as a team. */
export function TeamPreview({ people, onSave }: { people: Person[]; onSave: () => void }) {
  const clearTeam = useCalendar((s) => s.clearTeam);
  if (!people.length) return null;
  return (
    <div className="mt-4">
      <div className="flex h-7 items-center px-(--sidebar-row-content-inset) text-xs font-medium text-sidebar-muted-foreground">
        Team calendars
      </div>
      <div className="relative rounded-lg bg-sidebar-row-selected py-0.5">
        {people.map((person) => (
          <div
            key={person.key}
            title={person.email}
            className="flex h-7 items-center gap-2 px-(--sidebar-row-content-inset) text-body font-medium text-sidebar-foreground"
          >
            <span
              aria-hidden
              className="flex size-4 shrink-0 items-center justify-center rounded-full bg-sidebar-muted-foreground/45 text-4xs font-semibold text-sidebar-foreground"
              style={{ boxShadow: `0 0 0 1.5px ${person.color}` }}
            >
              {initials(person.name)}
            </span>
            <span className="min-w-0 flex-1 truncate">{person.name}</span>
          </div>
        ))}
        <button
          type="button"
          onClick={onSave}
          className="flex h-7 w-full cursor-pointer items-center gap-2 px-(--sidebar-row-content-inset) text-body text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          <BookmarkPlusIcon className="size-4 shrink-0" />
          Save as team
        </button>
        <HintTooltip label="Hide teammates" hint={<ShortcutText command="calendar.dismiss" />}>
          <button
            type="button"
            aria-label="Hide teammates"
            onClick={clearTeam}
            className="absolute -right-1.5 -top-1.5 flex size-5 cursor-pointer items-center justify-center rounded-full bg-sidebar-row-hover text-sidebar-muted-foreground shadow-[0_0_0_2px_var(--sidebar-surface)] outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <XIcon className="size-3" />
          </button>
        </HintTooltip>
      </div>
    </div>
  );
}

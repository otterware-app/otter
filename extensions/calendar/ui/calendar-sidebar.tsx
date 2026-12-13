import { useState } from "react";
import { PlusIcon } from "lucide-react";
import { SidebarSection, SidebarBody } from "@otter/ui/components/sidebar";
import { useConnectionAccounts } from "@otter/client/connections";
import { useCalendar } from "./calendar-store";
import { useCalendarPreferences, type Teammate } from "./preferences";
import { addTeam, renameTeam } from "./teams";
import { canBeDefault, defaultCalendarOf, useCalendars } from "./calendars";
import type { CalendarMode } from "./dates";
import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import { CalendarRow } from "./sidebar/calendar-row";
import { GroupActions } from "./sidebar/group-actions";
import { MiniMonth } from "./sidebar/mini-month";
import { TeamPreview } from "./sidebar/team-preview";

/** A team being named: a new one (with the people ⌘P is showing, when saved from there), or one renamed. */
type Naming = { id: string | null; name: string; members?: Teammate[] };

/** Every account's calendars, its mail on or not. */
export function CalendarSidebar({ mode }: { mode: CalendarMode }) {
  const accounts = useConnectionAccounts().data ?? [];
  const setPicking = useCalendar((s) => s.setPicking);
  const looking = useCalendar((s) => s.team);
  const { groups, visible, keys, lookingAt } = useCalendars(accounts);
  const { defaultCalendar: chosen } = useCalendarPreferences();
  const target = defaultCalendarOf(visible, chosen);
  const defaultKey = target && canBeDefault(target) ? target.key : undefined;
  const [naming, setNaming] = useState<Naming | null>(null);

  const name = naming?.name.trim() ?? "";
  const confirmName = () => {
    if (!naming || !name) return;
    if (naming.id) renameTeam(naming.id, name);
    else if (naming.members) {
      addTeam(name, naming.members);
      useCalendar.getState().clearTeam();
    } else setPicking({ teamId: addTeam(name) });
    setNaming(null);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col pt-2">
      <MiniMonth mode={mode} />
      <SidebarBody>
        <TeamPreview
          people={lookingAt}
          onSave={() => setNaming({ id: null, name: "", members: looking })}
        />
        {/* Teams, then each mailbox's calendars under its name, as Notion Calendar lists accounts. */}
        {groups.map((group) => (
          <SidebarSection
            key={group.id}
            title={group.title}
            action={
              <GroupActions
                group={group}
                onAdd={() => setPicking({ teamId: group.id })}
                onRename={() => setNaming({ id: group.id, name: group.title })}
                onNew={() => setNaming({ id: null, name: "" })}
              />
            }
          >
            {group.kind === "mailbox" || group.people.length ? (
              (group.kind === "mailbox" ? group.calendars : group.people).map((item) => (
                <CalendarRow
                  key={item.key}
                  item={item}
                  groupId={group.id}
                  keys={keys}
                  defaultKey={defaultKey}
                />
              ))
            ) : (
              <button
                type="button"
                onClick={() => setPicking({ teamId: group.id })}
                className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-(--sidebar-row-content-inset) text-body text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                <PlusIcon className="size-3.5" />
                Add someone
              </button>
            )}
          </SidebarSection>
        ))}
      </SidebarBody>
      <Dialog
        open={naming != null}
        onOpenChange={(open) => {
          if (!open) setNaming(null);
        }}
        title={naming?.id ? "Rename team" : "New team"}
        confirmLabel={naming?.id ? "Rename" : "Create"}
        confirmDisabled={!name}
        onConfirm={confirmName}
      >
        <Field label="Name" orientation="vertical">
          <Input
            value={naming?.name ?? ""}
            onChange={(e) => setNaming((n) => n && { ...n, name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                confirmName();
              }
            }}
            placeholder="e.g. Design"
            autoFocus
          />
        </Field>
      </Dialog>
    </div>
  );
}

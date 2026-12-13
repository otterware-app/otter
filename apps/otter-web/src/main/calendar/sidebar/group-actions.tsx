import { EllipsisIcon, EyeIcon, EyeOffIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { SidebarSectionAction } from "@otter/ui/components/sidebar";
import { removeTeam } from "../teams";
import { groupKey, setShown, type CalendarGroup } from "../calendars";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { IconButton } from "@otter/ui/components/button";
import { HintTooltip } from "@otter/ui/components/tooltip";

export function GroupActions({
  group,
  onAdd,
  onRename,
  onNew,
}: {
  group: CalendarGroup;
  onAdd: () => void;
  onRename: () => void;
  onNew: () => void;
}) {
  const label = group.hidden ? `Show ${group.title}` : `Hide ${group.title}`;
  return (
    <span className="flex items-center">
      {group.kind === "team" ? (
        <SidebarSectionAction label={`Add to ${group.title}`} onClick={onAdd} />
      ) : null}
      <HintTooltip label={label}>
        <IconButton
          label={label}
          size="icon-xs"
          aria-pressed={!group.hidden}
          onClick={() => setShown({ [groupKey(group.id)]: group.hidden })}
          className="hover:bg-sidebar-row-hover"
        >
          {group.hidden ? <EyeOffIcon className="size-3.5" /> : <EyeIcon className="size-3.5" />}
        </IconButton>
      </HintTooltip>
      {group.kind === "team" ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <IconButton
                label={`${group.title} options`}
                size="icon-xs"
                className="hover:bg-sidebar-row-hover"
              />
            }
          >
            <EllipsisIcon className="size-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="min-w-48">
            <DropdownMenuItem icon={<PlusIcon />} onClick={onAdd}>
              Add someone…
            </DropdownMenuItem>
            <DropdownMenuItem icon={<PencilIcon />} onClick={onRename}>
              Rename…
            </DropdownMenuItem>
            <DropdownMenuItem icon={<PlusIcon />} onClick={onNew}>
              New team…
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              icon={<Trash2Icon />}
              variant="destructive"
              onClick={() => removeTeam(group.team.id)}
            >
              Delete team
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </span>
  );
}

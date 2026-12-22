import { Button } from "@otter/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@otter/ui/components/dialog";
import { Kbd } from "@otter/ui/components/kbd";
import { cn } from "@otter/ui/lib/utils";
import { useState } from "react";
import {
  COMMAND_SCOPES,
  commandOf,
  rowsOf,
  sectionsOf,
  type KeybindingCommand,
} from "../keybindings/commands";
import { activeKeybindings, useCommandHandlers } from "../keybindings/dispatch";
import { shortcutText } from "../keybindings/keys";
import { commandsWith, keysOf, rangeShortcutLabel, type Keybinding } from "../keybindings/store";

const EVERYWHERE = COMMAND_SCOPES.global.place;

type Row = { id: string; name: string; keys: string[] };

function shortcutRows(rules: Keybinding[], commands: KeybindingCommand[]): Row[] {
  const rowOf = (command: KeybindingCommand): Row => ({
    id: command,
    name: commandOf(command).name,
    keys: keysOf(rules, command).map(shortcutText),
  });
  return rowsOf(commands).flatMap((row) => {
    if (typeof row === "string") return rowOf(row);
    const label = rangeShortcutLabel(rules, row);
    return label
      ? { id: row.id, name: row.name, keys: [label] }
      : commands.filter((command) => row.commands.some((id) => id === command)).map(rowOf);
  });
}

/** The shortcuts that worked where the user was when they asked, that place's first. */
export function ShortcutsDialog({ onCustomize }: { onCustomize: () => void }) {
  const [open, setOpen] = useState(false);
  const [rules, setRules] = useState<Keybinding[]>([]);
  useCommandHandlers({
    "keybindings.show": () => {
      setRules(activeKeybindings());
      setOpen(true);
    },
  });
  const sections = sectionsOf(
    commandsWith(rules).filter((command) => keysOf(rules, command).length > 0),
  ).toSorted((a, b) => Number(a.title === EVERYWHERE) - Number(b.title === EVERYWHERE));

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent size="xl" showCloseButton>
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>What works where you are now.</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 space-y-6 overflow-y-auto px-6">
          {sections.map((section) => (
            <section key={section.title}>
              <h3 className="mb-2 text-sm font-medium">{section.title}</h3>
              <div className="gap-x-10 sm:columns-2">
                {section.groups.map((group) => (
                  <div
                    key={group.title ?? section.title}
                    className={cn("mb-4 last:mb-0", group.title && "break-inside-avoid")}
                  >
                    {group.title ? (
                      <h4 className="mb-1 text-xs text-muted-foreground">{group.title}</h4>
                    ) : null}
                    {shortcutRows(rules, group.commands).map((row) => (
                      <div
                        key={row.id}
                        className="flex min-h-7 break-inside-avoid items-center justify-between gap-4 text-sm"
                      >
                        <span className="truncate">{row.name}</span>
                        <span className="flex shrink-0 gap-1">
                          {row.keys.map((key) => (
                            <Kbd key={key}>{key}</Kbd>
                          ))}
                        </span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
        <DialogFooter>
          <Button
            onClick={() => {
              setOpen(false);
              onCustomize();
            }}
          >
            All shortcuts
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

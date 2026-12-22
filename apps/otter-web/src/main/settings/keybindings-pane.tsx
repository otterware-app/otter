import { useRef, useState } from "react";
import { ChevronRightIcon, EllipsisIcon } from "lucide-react";
import { Badge } from "@otter/ui/components/badge";
import { IconButton } from "@otter/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import {
  SettingsPageContainer,
  SettingsSearchTarget,
  SettingsSectionHeader,
} from "@otter/ui/components/settings";
import { Toggle, ToggleGroup } from "@otter/ui/components/toggle-group";
import { cn } from "@otter/ui/lib/utils";
import {
  COMMAND_IDS,
  COMMAND_SCOPES,
  commandOf,
  rangeOf,
  rowsOf,
  scopeLabel,
  sectionsOf,
  type CommandRange,
  type KeybindingCommand,
} from "../keybindings/commands";
import { useCommandHandlers } from "../keybindings/dispatch";
import { shortcutText } from "../keybindings/keys";
import {
  commandsWith,
  isCustomized,
  keysOf,
  rangeShortcutLabel,
  removeKeybinding,
  resetKeybinding,
  useKeybindingsState,
  type Keybinding,
} from "../keybindings/store";
import { DirectorySearch } from "./directory-search";
import { KeyControl, WarningIcon, saveKeybinding } from "./keybinding-controls";
import { keybindingWarning } from "./keybinding-warnings";
import { keybindingSearchAnchorId, searchableSetting } from "./settings-catalog";

function CustomBadge() {
  return (
    <Badge className="h-4.5 rounded-sm border-border/80 px-1 text-2xs font-medium leading-none">
      Custom
    </Badge>
  );
}

function PartLabel({ command }: { command: KeybindingCommand }) {
  const { part } = COMMAND_SCOPES[commandOf(command).scope];
  return part ? <span className="shrink-0 text-xs text-muted-foreground">{part}</span> : null;
}

const warningsFor = (rules: Keybinding[], command: KeybindingCommand) =>
  keysOf(rules, command).flatMap((key) => keybindingWarning(rules, { command, key }) ?? []);

function CommandRow({ command, rules }: { command: KeybindingCommand; rules: Keybinding[] }) {
  const [adding, setAdding] = useState(false);
  const keys = keysOf(rules, command);
  const custom = isCustomized(rules, command);
  const { name } = commandOf(command);

  return (
    <SettingsSearchTarget
      id={keybindingSearchAnchorId(command)}
      data-slot="settings-row"
      className="group/row flex min-h-11 items-center gap-6 px-[17px] py-1"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 text-sm text-foreground">
        <span className="truncate">{name}</span>
        <PartLabel command={command} />
        {custom ? <CustomBadge /> : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
        <WarningIcon message={warningsFor(rules, command).join(" ") || null} />
        {keys.map((key) => (
          <KeyControl
            key={key}
            value={key}
            onChange={(next) => void saveKeybinding({ command, key: next }, { command, key })}
            onClear={() => void removeKeybinding({ command, key })}
          />
        ))}
        {adding || !keys.length ? (
          <KeyControl
            key={adding ? "adding" : "none"}
            value=""
            autoRecord={adding}
            onChange={(key) => {
              setAdding(false);
              void saveKeybinding({ command, key });
            }}
            onCancel={() => setAdding(false)}
          />
        ) : null}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <IconButton
                label={`More for ${name}`}
                size="icon-xs"
                className="opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 data-popup-open:opacity-100"
              />
            }
          >
            <EllipsisIcon className="size-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => setAdding(true)}>Add a shortcut</DropdownMenuItem>
            {custom ? (
              <DropdownMenuItem onClick={() => void resetKeybinding(command)}>
                Reset to default
              </DropdownMenuItem>
            ) : null}
            {keys.map((key) => (
              <DropdownMenuItem
                key={key}
                variant="destructive"
                onClick={() => void removeKeybinding({ command, key })}
              >
                Remove {shortcutText(key)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </SettingsSearchTarget>
  );
}

function RangeRow({
  range,
  shown,
  rules,
}: {
  range: CommandRange;
  /** Its commands that match the search. */
  shown: KeybindingCommand[];
  rules: Keybinding[];
}) {
  const [expanded, setExpanded] = useState(false);
  const open = expanded || shown.length < range.commands.length;
  const warnings = range.commands.flatMap((command) => warningsFor(rules, command));
  return (
    <div>
      <SettingsSearchTarget
        id={keybindingSearchAnchorId(range.id)}
        data-slot="settings-row"
        className="flex min-h-11 items-center gap-6 px-[17px] py-1"
      >
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setExpanded(!open)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          <span className="truncate">{range.name}</span>
          <PartLabel command={range.commands[0]} />
          {range.commands.some((command) => isCustomized(rules, command)) ? <CustomBadge /> : null}
          <ChevronRightIcon
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform",
              open && "rotate-90",
            )}
          />
        </button>
        <div className="flex shrink-0 items-center gap-1">
          <WarningIcon message={open ? null : warnings.join(" ") || null} />
          <span className="px-2.5 text-body text-muted-foreground">
            {rangeShortcutLabel(rules, range)}
          </span>
          <span className="size-6" />
        </div>
      </SettingsSearchTarget>
      {open ? (
        <div className="border-t border-border/40 ps-4 [&>*+*]:border-t [&>*+*]:border-border/40">
          {shown.map((command) => (
            <CommandRow key={command} command={command} rules={rules} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

const ALL = "All";
const CUSTOM = "Custom";

export function KeybindingsPane({ target }: { target?: string }) {
  const { rules, owner } = useKeybindingsState();
  return <KeybindingsEditor key={owner} rules={rules} target={target} />;
}

function KeybindingsEditor({ rules, target }: { rules: Keybinding[]; target?: string }) {
  const [browse, setBrowse] = useState({ query: "", filter: ALL, target });
  // The row a settings search asks for may be filtered out.
  if (browse.target !== target)
    setBrowse(target ? { query: "", filter: ALL, target } : { ...browse, target });
  const searchRef = useRef<HTMLInputElement>(null);
  useCommandHandlers({ "settings.search": () => searchRef.current?.focus() });

  const query = browse.query.trim().toLowerCase();
  const found = commandsWith(rules).filter((command) => {
    const { name, scope } = commandOf(command);
    const keys = keysOf(rules, command).flatMap((key) => [key, shortcutText(key)]);
    return [name, rangeOf(command)?.name, scopeLabel(scope), ...keys]
      .join(" ")
      .toLowerCase()
      .includes(query);
  });
  const custom = commandsWith(rules).some((command) => isCustomized(rules, command));
  const filter = browse.filter === CUSTOM && !custom ? ALL : browse.filter;
  const matching = (name: string) =>
    name === CUSTOM
      ? sectionsOf(found.filter((command) => isCustomized(rules, command)))
      : sectionsOf(found).filter(({ title }) => name === ALL || title === name);
  const sections = matching(filter);
  const filters = [
    ALL,
    ...sectionsOf(COMMAND_IDS).map(({ title }) => title),
    ...(custom ? [CUSTOM] : []),
  ];

  return (
    <SettingsPageContainer
      searchId={searchableSetting("keybindings").id}
      title="Keybindings"
      description="Shortcuts work in the module they’re listed under, or only in the part named beside them. To change one, click its keys and press the new ones."
    >
      <div className="space-y-3">
        <DirectorySearch
          ref={searchRef}
          label="Search keybindings"
          placeholder="Search by name or keys"
          query={browse.query}
          onChange={(next) => setBrowse({ ...browse, query: next })}
          onResetFilter={filter === ALL ? undefined : () => setBrowse({ ...browse, filter: ALL })}
        />
        <ToggleGroup
          aria-label="Filter keybindings"
          value={[filter]}
          className="max-w-full flex-wrap"
          onValueChange={([next]) => {
            if (next) setBrowse({ ...browse, filter: next });
          }}
        >
          {filters.map((name) => (
            <Toggle
              key={name}
              value={name}
              aria-label={name}
              className="h-7 gap-1.5 px-3 text-body"
            >
              {name}
              {query || name === CUSTOM ? (
                <span className="text-xs tabular-nums text-muted-foreground">
                  {matching(name)
                    .flatMap(({ groups }) => groups)
                    .reduce((count, { commands }) => count + commands.length, 0)}
                </span>
              ) : null}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
      {sections.map((section) => (
        <section key={section.title}>
          <SettingsSectionHeader title={section.title} />
          <div className="space-y-6">
            {section.groups.map((group) => (
              <div key={group.title ?? section.title}>
                {group.title ? (
                  <h3 className="mb-1 px-[17px] text-xs text-muted-foreground">{group.title}</h3>
                ) : null}
                <div className="[&>*+*]:border-t [&>*+*]:border-border/40">
                  {rowsOf(group.commands).map((row) =>
                    typeof row === "string" ? (
                      <CommandRow key={row} command={row} rules={rules} />
                    ) : (
                      <RangeRow
                        key={row.id}
                        range={row}
                        shown={group.commands.filter((command) => rangeOf(command) === row)}
                        rules={rules}
                      />
                    ),
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
      {sections.length === 0 ? (
        <div className="py-12 text-center text-sm text-muted-foreground">
          No keybindings match your search.
        </div>
      ) : null}
    </SettingsPageContainer>
  );
}

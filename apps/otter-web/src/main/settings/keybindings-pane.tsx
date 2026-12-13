import { useEffect, useMemo, useRef, useState } from "react";
import { EllipsisIcon, PlusIcon, SearchIcon, XIcon } from "lucide-react";
import { Badge } from "@otter/ui/components/badge";
import { Input } from "@otter/ui/components/input";
import {
  DEFAULT_KEYBINDINGS,
  KEYBINDING_COMMANDS,
  commandLabel,
  labelMoveCommand,
  type KeybindingCommand,
  type KeybindingRule,
} from "../keybindings/commands";
import { normalizeKey, normalizeWhen, parseShortcut } from "../keybindings/keys";
import {
  isDefaultRule,
  removeKeybinding,
  resetKeybinding,
  useKeybindingsState,
} from "../keybindings/store";
import { useCommandHandlers } from "../keybindings/dispatch";
import { useAccounts, useAllAccountLabels } from "@otter/extension-mail/client/hooks";
import { keybindingSearchAnchorId, searchableSetting } from "./settings-catalog";
import { Button, IconButton } from "@otter/ui/components/button";
import { HintTooltip } from "@otter/ui/components/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import {
  SettingsGroup,
  SettingsPageContainer,
  SettingsRow,
  SettingsSearchTarget,
  SettingsSectionHeader,
} from "@otter/ui/components/settings";
import { KeyControl, WhenControl, WarningIcon, saveKeybinding } from "./keybinding-controls";
import { keybindingWarning, type BindingRow } from "./keybinding-warnings";

function KeybindingRow({
  row,
  rows,
  searchId,
}: {
  row: BindingRow;
  rows: BindingRow[];
  searchId?: string;
}) {
  const { rule } = row;
  const [keyDraft, setKeyDraft] = useState(rule.key);
  const [whenDraft, setWhenDraft] = useState(rule.when ?? "");
  const [recording, setRecording] = useState(false);
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- Reset the local recording/editing session when its binding or dialog changes.
    setKeyDraft(rule.key);
    setWhenDraft(rule.when ?? "");
  }, [rule.key, rule.when]);
  const dirty =
    normalizeKey(keyDraft) !== normalizeKey(rule.key) ||
    normalizeWhen(whenDraft) !== normalizeWhen(rule.when);
  const defaults = DEFAULT_KEYBINDINGS.filter((d) => d.command === rule.command);
  const warning = keybindingWarning(rows, row.id, keyDraft, whenDraft);
  const commit = () =>
    void saveKeybinding(
      { command: rule.command, key: keyDraft, when: whenDraft || undefined },
      rule,
    );

  return (
    <SettingsSearchTarget
      id={searchId}
      data-slot="settings-row"
      className="group/row flex min-h-14 items-center gap-6 px-[17px] py-2"
    >
      <div className="min-w-0 flex-1">
        <div className="flex min-h-5 items-center gap-2 text-sm text-foreground">
          <HintTooltip label={rule.command}>
            <span className="truncate">{splitCommandLabel(rule.command).name}</span>
          </HintTooltip>
          {row.source === "Custom" ? (
            <Badge className="h-4.5 rounded-sm border-border/80 px-1 text-2xs font-medium leading-none">
              Custom
            </Badge>
          ) : null}
        </div>
        <WhenControl value={whenDraft} onChange={setWhenDraft} />
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        <WarningIcon message={warning} />
        {row.source === "Custom" ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <IconButton
                  label="More"
                  size="icon-xs"
                  className="opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 data-popup-open:opacity-100"
                />
              }
            >
              <EllipsisIcon className="size-3.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {defaults.length > 0 ? (
                <DropdownMenuItem onClick={() => void resetKeybinding(rule.command)}>
                  Reset to default
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem variant="destructive" onClick={() => void removeKeybinding(rule)}>
                Remove
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {dirty ? (
          <>
            <Button
              variant="ghost-muted"
              size="xs"
              onClick={() => {
                setKeyDraft(rule.key);
                setWhenDraft(rule.when ?? "");
              }}
            >
              Cancel
            </Button>
            <Button variant="primary" size="xs" onClick={commit}>
              Save
            </Button>
          </>
        ) : null}
        <KeyControl
          value={keyDraft}
          recording={recording}
          onRecordingChange={setRecording}
          onChange={setKeyDraft}
        />
      </div>
    </SettingsSearchTarget>
  );
}

function splitCommandLabel(command: string): { group: string; name: string } {
  const label = commandLabel(command);
  const at = label.indexOf(": ");
  return at < 0
    ? { group: "Other", name: label }
    : { group: label.slice(0, at), name: label.slice(at + 2) };
}

const COMMAND_OPTIONS = [...KEYBINDING_COMMANDS].sort((a, b) =>
  commandLabel(a).localeCompare(commandLabel(b)),
);

function useUserLabelNames(): string[] {
  const accountIds = (useAccounts().data ?? []).map((a) => a.id);
  const perAccount = useAllAccountLabels(accountIds);
  const names = new Set<string>();
  for (const { labels } of perAccount) {
    for (const l of labels) if (l.type === "user") names.add(l.name);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

function NewKeybindingRow({ rows, onDone }: { rows: BindingRow[]; onDone: () => void }) {
  const labelNames = useUserLabelNames();
  const [command, setCommand] = useState<KeybindingCommand | "">("");
  const [key, setKey] = useState("");
  const [when, setWhen] = useState("");
  const [recording, setRecording] = useState(false);
  const warning = key ? keybindingWarning(rows, "__new__", key, when) : null;
  const canSave = command !== "" && parseShortcut(key) !== null;
  const commands = [...COMMAND_OPTIONS, ...labelNames.map(labelMoveCommand)].map((c) => ({
    value: c,
    label: commandLabel(c),
  }));

  return (
    <SettingsRow
      title="New keybinding"
      description={<WhenControl value={when} onChange={setWhen} />}
      control={
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <Select
            items={commands}
            value={command}
            onValueChange={(v) => {
              if (v) setCommand(v);
            }}
          >
            <SelectTrigger variant="pill" className="w-52">
              <SelectValue placeholder="Command" />
            </SelectTrigger>
            <SelectContent>
              {commands.map((c) => (
                <SelectItem key={c.value} value={c.value}>
                  {c.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <WarningIcon message={warning} />
          <KeyControl
            value={key}
            recording={recording}
            onRecordingChange={setRecording}
            onChange={setKey}
          />
          <Button
            variant="primary"
            size="sm"
            disabled={!canSave}
            onClick={() => {
              if (command === "") return;
              void saveKeybinding({ command, key, when: when || undefined }).then(onDone);
            }}
          >
            Save
          </Button>
          <IconButton label="Cancel" onClick={onDone}>
            <XIcon className="size-3.5" />
          </IconButton>
        </div>
      }
    />
  );
}

export function KeybindingsPane() {
  const { rules, owner } = useKeybindingsState();
  return <KeybindingsEditor key={owner} rules={rules} />;
}

function KeybindingsEditor({ rules }: { rules: KeybindingRule[] }) {
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (searchOpen) searchRef.current?.focus();
  }, [searchOpen]);
  useCommandHandlers({ "search.focus": () => setSearchOpen(true) });

  const rows = useMemo<BindingRow[]>(
    () =>
      rules
        .map((rule, i) => ({
          id: `${i}:${rule.command}:${rule.key}`,
          rule,
          source: isDefaultRule(rule) ? ("Default" as const) : ("Custom" as const),
        }))
        .sort(
          (a, b) =>
            commandLabel(a.rule.command).localeCompare(commandLabel(b.rule.command)) ||
            a.rule.key.localeCompare(b.rule.key),
        ),
    [rules],
  );
  const q = query.trim().toLowerCase();
  const visible = q
    ? rows.filter((r) =>
        [r.rule.command, commandLabel(r.rule.command), r.rule.key, r.rule.when ?? "", r.source]
          .join(" ")
          .toLowerCase()
          .includes(q),
      )
    : rows;
  const count = visible.length + (adding ? 1 : 0);

  const header = (
    <div className="flex items-center gap-1.5">
      {searchOpen ? (
        <div className="relative w-52">
          <SearchIcon className="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={searchRef}
            size="sm"
            value={query}
            placeholder="Search keybindings"
            onChange={(e) => setQuery(e.target.value)}
            onBlur={() => !query && setSearchOpen(false)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setQuery("");
                setSearchOpen(false);
              }
            }}
            className="ps-7 pe-2 text-body"
          />
        </div>
      ) : (
        <>
          <span className="text-xs text-muted-foreground">
            {count} binding{count === 1 ? "" : "s"}
          </span>
          <HintTooltip label="Search keybindings">
            <IconButton label="Search keybindings" onClick={() => setSearchOpen(true)}>
              <SearchIcon className="size-4" />
            </IconButton>
          </HintTooltip>
        </>
      )}
      <HintTooltip label="Add keybinding">
        <IconButton label="Add keybinding" onClick={() => setAdding(true)}>
          <PlusIcon className="size-4" />
        </IconButton>
      </HintTooltip>
    </div>
  );

  const firstRowIds = new Set(
    new Map(visible.toReversed().map((row) => [row.rule.command, row.id])).values(),
  );

  const groups: { name: string; rows: BindingRow[] }[] = [];
  for (const row of visible) {
    const name = splitCommandLabel(row.rule.command).group;
    const last = groups[groups.length - 1];
    if (last?.name === name) last.rows.push(row);
    else groups.push({ name, rows: [row] });
  }

  return (
    <SettingsPageContainer
      searchId={searchableSetting("keybindings").id}
      title="Keybindings"
      description="To change a shortcut, click its keys and press the new ones."
      action={header}
    >
      {adding ? (
        <SettingsGroup>
          <NewKeybindingRow rows={rows} onDone={() => setAdding(false)} />
        </SettingsGroup>
      ) : null}
      <div className="space-y-7">
        {groups.map((group) => (
          <section key={group.name}>
            <SettingsSectionHeader title={group.name} muted />
            <div className="[&>*+*]:border-t [&>*+*]:border-border/40">
              {group.rows.map((row) => (
                <KeybindingRow
                  key={row.id}
                  row={row}
                  rows={rows}
                  searchId={
                    firstRowIds.has(row.id) ? keybindingSearchAnchorId(row.rule.command) : undefined
                  }
                />
              ))}
            </div>
          </section>
        ))}
      </div>
      {visible.length === 0 && !adding ? (
        <div className="py-12 text-center text-sm text-muted-foreground">
          No keybindings match your search.
        </div>
      ) : null}
    </SettingsPageContainer>
  );
}

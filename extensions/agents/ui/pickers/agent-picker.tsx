import { showHighlighted, usePickerCursor } from "@otter/otter-web/extension-kit/use-picker-cursor";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CheckIcon, PlusIcon, SearchIcon } from "lucide-react";
import { AgentFace, kindName } from "../agent-providers";
import { agentContribution } from "@otter/otter-web/extension-kit/extensions/registry";
import {
  agentItems,
  pickedAgent,
  searchAgentItems,
  type AgentItem,
} from "../../client/model-picker.ts";
import { AGENT_PICKER_JUMP_COMMANDS } from "@otter/otter-web/extension-kit/keybindings/commands";
import {
  matchesCommand,
  useCommandHandlers,
  useKeybindingContext,
} from "@otter/otter-web/extension-kit/keybindings/dispatch";
import {
  ShortcutText,
  shortcutLabelFor,
  useKeybindingsState,
} from "@otter/otter-web/extension-kit/keybindings/store";
import { menuRowClassName } from "@otter/ui/components/dropdown-menu";
import { Popover, PopoverPopup, PopoverTrigger } from "@otter/ui/components/popover";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { Kbd } from "@otter/ui/components/kbd";
import { cn } from "@otter/ui/lib/utils";
import { agentApi, type AgentId, type ProviderSnapshot } from "../../client/api.ts";
import { appApi } from "@otter/otter-web/extension-kit/app-api";
import { COMPOSER_CONTROL, ComposerControlChevron, closeFocus } from "./picker-controls";

function AgentRow({
  id,
  item,
  highlighted,
  selected,
  jumpLabel,
  onHover,
  onPick,
}: {
  id: string;
  item: AgentItem;
  highlighted: boolean;
  selected: boolean;
  jumpLabel: string | null;
  onHover: () => void;
  onPick: () => void;
}) {
  const disabled = item.status !== null;
  return (
    <div
      role="option"
      id={id}
      ref={highlighted ? showHighlighted : undefined}
      aria-selected={selected}
      aria-disabled={disabled}
      data-highlighted={highlighted || undefined}
      onMouseMove={onHover}
      onClick={disabled ? undefined : onPick}
      className={cn(
        menuRowClassName,
        "group h-11 w-full min-w-0 shrink-0 px-2",
        disabled && "cursor-default",
      )}
    >
      <span
        className={cn("flex size-7 shrink-0 items-center justify-center", disabled && "opacity-50")}
      >
        <AgentFace provider={item.provider} agent={item.agent} className="size-6" />
      </span>
      <span className={cn("flex min-w-0 flex-1 flex-col", disabled && "opacity-60")}>
        <span className="truncate leading-5 text-foreground">{item.name}</span>
        <span className="truncate text-xs leading-4 text-muted-foreground">
          {item.status ? `${item.detail} · ${item.status}` : item.detail}
        </span>
      </span>
      {jumpLabel ? (
        <Kbd className="hidden group-data-[highlighted]:inline-flex">{jumpLabel}</Kbd>
      ) : null}
      <CheckIcon
        aria-hidden
        className={cn("size-4 shrink-0 text-foreground", !selected && "invisible")}
      />
    </div>
  );
}

function AgentPickerContent({
  providers,
  activeKey,
  onPick,
  onAdd,
  onClose,
}: {
  providers: ProviderSnapshot[];
  activeKey: string | null;
  onPick: (item: AgentItem) => void;
  onAdd: () => void;
  onClose: () => void;
}) {
  useKeybindingContext("agentPickerOpen", true);
  const { resolved } = useKeybindingsState();
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const all = useMemo(
    () => agentItems(providers, (kind) => Boolean(agentContribution(kind)?.subAgents), kindName),
    [providers],
  );
  const items = useMemo(() => searchAgentItems(all, query), [all, query]);
  const cursor = usePickerCursor(
    [...items.map((item) => (item.status === null ? item.key : null)), ""],
    query.trim() ? null : activeKey,
  );
  const highlight = cursor.index;
  useLayoutEffect(() => {
    searchRef.current?.focus({ preventScroll: true });
  }, []);

  const pick = (index: number) => {
    if (index === items.length) return onAdd();
    const item = items[index];
    if (item && item.status === null) onPick(item);
  };

  return (
    <div
      className="flex max-h-96 w-screen max-w-80 flex-col overflow-hidden"
      data-agent-picker-content
    >
      <div className="min-w-0 shrink-0 mx-(--menu-inset) mt-(--menu-inset) rounded-xl bg-foreground/5 px-3 py-1">
        <div className="relative">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute left-0 top-1.5 size-4 shrink-0 text-muted-foreground"
          />
          <input
            ref={searchRef}
            value={query}
            role="combobox"
            aria-expanded
            aria-controls={cursor.id}
            aria-activedescendant={cursor.activeId}
            onChange={(e) => {
              cursor.reset();
              setQuery(e.target.value);
            }}
            placeholder="Search agents…"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            aria-label="Search agents"
            className="h-7 w-full bg-transparent ps-6 font-sans text-body leading-7 text-foreground outline-none placeholder:text-muted-foreground"
            onKeyDown={(e) => {
              const native = e.nativeEvent;
              if (native.isComposing) return;
              const jump = AGENT_PICKER_JUMP_COMMANDS.findIndex((c) => matchesCommand(native, c));
              if (jump >= 0 && jump < items.length) {
                e.preventDefault();
                e.stopPropagation();
                pick(jump);
                return;
              }
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const delta = e.key === "ArrowDown" ? 1 : -1;
                e.stopPropagation();
                cursor.move(delta);
                return;
              }
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                pick(highlight);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onClose();
                return;
              }
              e.stopPropagation();
            }}
          />
        </div>
      </div>
      <div
        id={cursor.id}
        role="listbox"
        aria-label="Agents"
        className="relative min-h-0 flex-1 overflow-y-auto overscroll-y-contain p-(--menu-inset)"
      >
        {items.map((item, index) => (
          <AgentRow
            key={item.key}
            id={cursor.optionId(index)}
            item={item}
            highlighted={index === highlight}
            selected={item.key === activeKey}
            jumpLabel={
              index < AGENT_PICKER_JUMP_COMMANDS.length
                ? shortcutLabelFor(resolved, AGENT_PICKER_JUMP_COMMANDS[index])
                : null
            }
            onHover={() => cursor.hover(index)}
            onPick={() => onPick(item)}
          />
        ))}
        {items.length === 0 && query.trim() ? (
          <div className="px-2 py-4 text-center text-sm text-muted-foreground">No agents found</div>
        ) : null}
        <div
          role="option"
          aria-selected={false}
          id={cursor.optionId(items.length)}
          ref={highlight === items.length ? showHighlighted : undefined}
          data-highlighted={highlight === items.length || undefined}
          onMouseMove={() => cursor.hover(items.length)}
          onClick={onAdd}
          className={cn(
            menuRowClassName,
            "h-9 w-full px-2 text-muted-foreground data-highlighted:text-foreground",
          )}
        >
          <span className="flex size-7 shrink-0 items-center justify-center">
            <PlusIcon className="size-4" />
          </span>
          Add agent
        </div>
      </div>
    </div>
  );
}

/**
 * Who a chat talks to: the agents you added, each as it shows itself (an OpenClaw gateway's own
 * agents among them). A started chat stays with its agent.
 */
export function AgentPicker({
  providers,
  active,
  agent = null,
  locked,
  featured = false,
  onPick,
  returnFocus,
  className,
}: {
  providers: ProviderSnapshot[];
  active: ProviderSnapshot | undefined;
  /** The gateway's agent a started chat is bound to (OpenClaw). */
  agent?: string | null;
  locked: boolean;
  featured?: boolean;
  onPick: (id: AgentId, agent: string | null) => void;
  returnFocus?: () => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  useCommandHandlers({ "agentPicker.toggle": () => (locked ? false : setOpen((o) => !o)) });
  // An agent's models change as its logins do (varys): listed again each time the picker opens.
  useEffect(() => {
    if (open) void agentApi.refreshProviders().catch(() => {});
  }, [open]);
  const {
    slug,
    label,
    key: activeKey,
  } = pickedAgent(active, agent, Boolean(active && agentContribution(active.kind)?.subAgents));
  const face = (
    <span className={cn("flex min-w-0 flex-1 items-center", featured ? "gap-3" : "gap-1.5")}>
      <AgentFace
        provider={active}
        agent={slug}
        className={featured ? "size-9 text-3xl" : "size-4"}
      />
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </span>
  );

  if (locked)
    return (
      <HintTooltip label={`This chat is with ${label}. Start a new chat to talk to another agent.`}>
        <span
          data-chat-agent-picker
          className={cn(
            COMPOSER_CONTROL,
            "min-w-0 max-w-48 shrink cursor-default text-foreground/90 hover:bg-transparent",
            className,
          )}
        >
          {face}
        </span>
      </HintTooltip>
    );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <HintTooltip label="Choose agent" hint={<ShortcutText command="agentPicker.toggle" />}>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={`Agent: ${label}`}
              data-chat-agent-picker
              className={cn(
                COMPOSER_CONTROL,
                "min-w-0 shrink justify-between",
                featured
                  ? "h-12 max-w-lg gap-2 ps-1.5 pe-4 text-2xl font-medium tracking-tight text-foreground"
                  : "max-w-48 text-foreground/90 sm:max-w-56",
                className,
              )}
            />
          }
        >
          {face}
          <ComposerControlChevron />
        </PopoverTrigger>
      </HintTooltip>
      <PopoverPopup
        side={featured ? "bottom" : "top"}
        align={featured ? "center" : "start"}
        sideOffset={6}
        padding="none"
        finalFocus={closeFocus(returnFocus)}
      >
        <AgentPickerContent
          providers={providers.filter((p) => p.enabled || p.id === active?.id)}
          activeKey={activeKey}
          onClose={() => setOpen(false)}
          onAdd={() => {
            setOpen(false);
            void appApi.openSettings({ pane: "agents" });
          }}
          onPick={(item) => {
            onPick(item.provider.id, item.agent);
            setOpen(false);
          }}
        />
      </PopoverPopup>
    </Popover>
  );
}

import { useState } from "react";
import {
  AlarmClockIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  LaptopIcon,
  MessageCircleQuestionIcon,
  PinIcon,
  ShieldQuestionIcon,
  SquarePenIcon,
  type LucideIcon,
} from "lucide-react";
import { AgentAvatar } from "../agent-providers";
import { TAB_ICONS } from "../chat-context-panel";
import { regenerateChatTitle, renameChatAs } from "../../client/chat-actions.ts";
import { rowRecedes, usedTabKinds, type ChatStatus } from "../../client/chat-list.ts";
import { loadChat } from "../../client/chat-store.ts";
import {
  chatLastMessageAt,
  chatSettledAt,
  shortAgo,
  tabsSummary,
  wakesIn,
  type ChatShelf,
} from "../../client/chat-shelves.ts";
import { dropVerb } from "./drag";
import { DropBadge } from "./chat-list";
import { TitleInput } from "../chat-title";
import { PLACE } from "@otter/otter-web/extension-kit/place-menu";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import type { ChatSummary } from "./use-sidebar-chats";
import type { ChatDrag } from "./use-sidebar-drag";
import { ChatRowMenu, RowActions } from "./row-actions";
import { DRAFT_PEN, DRAFT_SURFACE } from "./draft-row";

/** The row's time or status, which its controls take the place of on hover (T3 Code's). */
const ROW_END_HIDES = "group-hover/row:invisible group-has-focus-visible/row:invisible";
const STATUS_LOOK: Record<ChatStatus, { icon: LucideIcon; className: string }> = {
  approval: { icon: ShieldQuestionIcon, className: "text-warning-foreground" },
  input: { icon: MessageCircleQuestionIcon, className: "text-question-foreground" },
  working: { icon: CircleDashedIcon, className: "text-info-foreground" },
  failed: { icon: CircleAlertIcon, className: "text-destructive-foreground" },
  done: { icon: CircleCheckIcon, className: "text-success-foreground" },
};

export function useChatTitles() {
  const [editing, setEditing] = useState<string | null>(null);
  const [regenerating, setRegenerating] = useState<ReadonlySet<string>>(new Set());
  const regenerate = (id: string) => {
    setRegenerating((ids) => new Set(ids).add(id));
    void regenerateChatTitle(id).finally(() =>
      setRegenerating((ids) => {
        const next = new Set(ids);
        next.delete(id);
        return next;
      }),
    );
  };
  return { editing, setEditing, regenerating, regenerate };
}

export function ChatRow({
  summary,
  shelf,
  dragging,
  drag,
  now,
  onSelect,
  editor,
}: {
  summary: ChatSummary;
  shelf: ChatShelf;
  dragging: boolean;
  drag: ChatDrag;
  now: number;
  onSelect: (id: string) => void;
  editor: ReturnType<typeof useChatTitles>;
}) {
  const { chat: c, selected, agent, name, titles, status, unread, drafted } = summary;
  const { editing, setEditing, regenerating, regenerate } = editor;
  const { to: dragTo, from, sweep, startSweep } = drag;
  const look = status && STATUS_LOOK[status.kind];
  const recede = rowRecedes(status, unread, selected);
  const card = shelf === "pinned" || shelf === "active";
  const renaming = editing === c.id;
  const busy = regenerating.has(c.id);
  const startRename = () => setEditing(c.id);

  const swept = sweep?.ids.has(c.id) ? (sweep.action === "unsnooze" ? "wake" : sweep.action) : null;
  const verb = dragging && from ? dropVerb(from, dragTo) : swept;
  const badge = verb ? <DropBadge verb={verb} /> : null;
  const draftPen = drafted ? (
    <HintTooltip label="Unsent draft">
      <SquarePenIcon aria-label="Unsent draft" className={DRAFT_PEN} />
    </HintTooltip>
  ) : null;
  const elsewhere = summary.elsewhere ? (
    <HintTooltip label={`On ${summary.elsewhere}`}>
      <LaptopIcon
        aria-label={`On ${summary.elsewhere}`}
        className="ms-auto size-3.5 shrink-0 text-sidebar-muted-foreground/70"
      />
    </HintTooltip>
  ) : null;
  const used = usedTabKinds(c.tabs);
  const meta =
    used.length > 0 ? (
      <span className="mt-0.5 flex h-4 min-w-0 items-center gap-1.5 text-secondary-label">
        <HintTooltip label={tabsSummary(c.tabs)}>
          <span
            role="img"
            aria-label={tabsSummary(c.tabs)}
            className="flex shrink-0 items-center gap-1.5"
          >
            {used.map((kind) => {
              const Icon = TAB_ICONS[kind];
              return <Icon key={kind} aria-hidden className="size-3 shrink-0" />;
            })}
          </span>
        </HintTooltip>
        {elsewhere}
      </span>
    ) : null;
  const title = renaming ? (
    <TitleInput
      title={c.title}
      onDone={(next) => {
        setEditing(null);
        if (next !== null) renameChatAs(c.id, next, titles);
      }}
    />
  ) : (
    <span
      className={cn(
        "min-w-0 flex-1 truncate text-sm",
        recede ? "font-normal" : "font-medium",
        card
          ? recede
            ? "text-sidebar-foreground/75 group-hover/row:text-sidebar-foreground"
            : "text-sidebar-foreground"
          : cn(
              "group-hover/row:text-sidebar-foreground group-has-focus-visible/row:text-sidebar-foreground",
              recede
                ? "text-secondary-label"
                : selected || status?.kind === "input"
                  ? "text-sidebar-foreground"
                  : unread
                    ? "text-sidebar-muted-foreground"
                    : "text-secondary-label/70",
            ),
        busy && "opacity-55",
      )}
    >
      {c.title}
    </span>
  );
  const end =
    shelf === "snoozed" ? (
      <span className="flex items-center gap-1 text-info-foreground">
        <AlarmClockIcon aria-label="Wakes in" className="size-3" />
        {wakesIn(c.snoozedUntil ?? now, now)}
      </span>
    ) : status && look && card ? (
      <span className={cn("flex min-w-0 items-center gap-1 font-medium", look.className)}>
        <look.icon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0",
            status.kind === "working" && "animate-spin [animation-duration:3s]",
          )}
        />
        <span className="sr-only">{status.title}</span>
        <span aria-hidden className="truncate">
          {status.label}
        </span>
      </span>
    ) : (
      shortAgo(shelf === "settled" ? chatSettledAt(c, now) : chatLastMessageAt(c), now)
    );
  const endSlot = renaming ? null : dragging || swept ? (
    badge
  ) : (
    <span
      className={cn(
        "ms-auto flex shrink-0 items-center ps-1 text-xs tabular-nums text-secondary-label",
        ROW_END_HIDES,
      )}
    >
      {end}
    </span>
  );
  const body = card ? (
    <>
      <span className="flex h-5 min-w-0 items-center gap-1.5">
        {draftPen}
        <AgentAvatar id={c.provider} agent={agent} className="size-4 shrink-0" />
        {c.pinnedAt != null && (!dragging || dragTo === "pinned") ? (
          <PinIcon
            aria-label="Pinned"
            className="size-3 shrink-0 text-sidebar-muted-foreground/65"
          />
        ) : null}
        <span className="min-w-0 flex-1 truncate text-xs text-secondary-label">{name}</span>
        {endSlot}
      </span>
      <span className="mt-1 flex min-w-0 items-center gap-1.5">
        {title}
        {meta ? null : elsewhere}
      </span>
      {meta}
    </>
  ) : (
    <>
      <span
        className={cn(
          "flex shrink-0 items-center transition-opacity",
          (!selected || shelf === "settled") &&
            "opacity-40 grayscale group-hover/row:opacity-100 group-hover/row:grayscale-0 group-has-focus-visible/row:opacity-100 group-has-focus-visible/row:grayscale-0",
        )}
      >
        <AgentAvatar id={c.provider} agent={agent} className="size-4" />
      </span>
      {draftPen}
      {title}
      {endSlot}
    </>
  );
  const bodyClass = card
    ? "flex w-full min-w-0 flex-col px-(--sidebar-row-content-inset) py-(--sidebar-content-inset) text-left outline-none"
    : "flex h-9 w-full min-w-0 items-center gap-2.5 px-(--sidebar-row-content-inset) text-left outline-none";
  const prefetch = () => {
    if (!c.loaded) void loadChat(c.id);
  };
  return (
    <ChatRowMenu
      chat={c}
      shelf={shelf}
      now={now}
      titles={titles}
      regenerating={busy}
      onOpen={() => onSelect(c.id)}
      onRename={startRename}

      onRegenerate={() => regenerate(c.id)}
    >
      <div
        className={cn(
          "group/row relative w-full min-w-0 rounded-lg select-none",
          !renaming && "has-focus-visible:ring-2 has-focus-visible:ring-focus-ring",
          dragging
            ? "surface-glass text-sidebar-foreground"
            : selected || swept
              ? "bg-sidebar-row-selected text-sidebar-foreground"
              : drafted
                ? cn(DRAFT_SURFACE, "text-sidebar-foreground")
                : "text-sidebar-foreground hover:bg-sidebar-row-hover",
          shelf === "settled" &&
            !selected &&
            !dragging &&
            !swept &&
            "[&:not(:hover):not(:focus-within)_*]:text-secondary-label",
          recede &&
            status?.kind === "working" &&
            !dragging &&
            "opacity-70 hover:opacity-100 focus-within:opacity-100",
        )}
      >
        {renaming ? (
          <div className={bodyClass}>{body}</div>
        ) : (
          <button
            type="button"

            onPointerEnter={prefetch}
            onPointerDown={prefetch}
            onClick={() => {
              prefetch();
              onSelect(c.id);
            }}
            {...PLACE}
            onDoubleClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              startRename();
            }}
            onKeyDown={(e) => {
              if (e.key !== "F2") return;
              e.preventDefault();
              startRename();
            }}
            aria-current={selected ? "page" : undefined}
            aria-busy={busy || undefined}
            className={cn(bodyClass, "cursor-pointer")}
          >
            {body}
          </button>
        )}

        {!renaming && !dragging && !sweep ? (
          <RowActions
            chatId={c.id}
            shelf={shelf}
            drafted={drafted}
            now={now}
            startSweep={startSweep}
          />
        ) : null}
      </div>
    </ChatRowMenu>
  );
}

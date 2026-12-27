import { useState, type ReactNode } from "react";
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
  TerminalIcon,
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
import { dropVerb, isCard, type DropVerb } from "./drag";
import { DropBadge } from "./chat-list";
import { TitleInput } from "../chat-title";
import { PLACE } from "@otter/otter-web/extension-kit/place-menu";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import type { ChatSummary } from "./use-sidebar-chats";
import type { ChatDrag } from "./use-sidebar-drag";
import { ChatRowMenu, RowActions } from "./row-actions";
import { DRAFT_PEN, DRAFT_SURFACE } from "./draft-row";

const HIDES_BEHIND_ROW_CONTROLS = "group-hover/row:invisible group-has-focus-visible/row:invisible";
const STATUS_LOOK: Record<ChatStatus, { icon: LucideIcon; className: string }> = {
  approval: { icon: ShieldQuestionIcon, className: "text-warning-foreground" },
  input: { icon: MessageCircleQuestionIcon, className: "text-question-foreground" },
  working: { icon: CircleDashedIcon, className: "text-info-foreground" },
  failed: { icon: CircleAlertIcon, className: "text-destructive-foreground" },
  background: { icon: TerminalIcon, className: "text-sidebar-muted-foreground" },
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

type RowProps = { summary: ChatSummary; shelf: ChatShelf; now: number };

function DraftPen() {
  return (
    <HintTooltip label="Unsent draft">
      <SquarePenIcon aria-label="Unsent draft" className={DRAFT_PEN} />
    </HintTooltip>
  );
}

const recedes = ({ status, unread, selected }: ChatSummary) => rowRecedes(status, unread, selected);

const cardTitleTone = (recede: boolean) =>
  recede
    ? "text-sidebar-foreground/75 group-hover/row:text-sidebar-foreground"
    : "text-sidebar-foreground";

function slimTitleTone({ selected, status, unread }: ChatSummary, recede: boolean) {
  if (recede) return "text-secondary-label";
  if (selected || status?.kind === "input") return "text-sidebar-foreground";
  return unread ? "text-sidebar-muted-foreground" : "text-secondary-label/70";
}

function RowTitle({ summary, card, busy }: { summary: ChatSummary; card: boolean; busy: boolean }) {
  const recede = recedes(summary);
  const tone = card
    ? cardTitleTone(recede)
    : cn(
        "group-hover/row:text-sidebar-foreground group-has-focus-visible/row:text-sidebar-foreground",
        slimTitleTone(summary, recede),
      );
  return (
    <span
      className={cn(
        "min-w-0 flex-1 truncate text-sm",
        recede ? "font-normal" : "font-medium",
        tone,
        busy && "opacity-55",
      )}
    >
      {summary.chat.title}
    </span>
  );
}

function StatusLabel({ status }: { status: NonNullable<ChatSummary["status"]> }) {
  const { icon: Icon, className } = STATUS_LOOK[status.kind];
  return (
    <span className={cn("flex min-w-0 items-center gap-1 font-medium", className)}>
      <Icon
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
  );
}

function StatusOrTime({ summary: { chat, status }, shelf, now }: RowProps) {
  if (shelf === "snoozed")
    return (
      <span className="flex items-center gap-1 text-info-foreground">
        <AlarmClockIcon aria-label="Wakes in" className="size-3" />
        {wakesIn(chat.snoozedUntil ?? now, now)}
      </span>
    );
  if (status && isCard(shelf)) return <StatusLabel status={status} />;
  return shortAgo(shelf === "settled" ? chatSettledAt(chat, now) : chatLastMessageAt(chat), now);
}

type DropState = { dragging: boolean; to: ChatShelf | null; verb: DropVerb | null; swept: boolean };

function RowEnd({ drop, ...row }: RowProps & { drop: DropState }) {
  if (drop.dragging || drop.swept) return drop.verb ? <DropBadge verb={drop.verb} /> : null;
  return (
    <span
      className={cn(
        "ms-auto flex shrink-0 items-center ps-1 text-xs tabular-nums text-secondary-label",
        HIDES_BEHIND_ROW_CONTROLS,
      )}
    >
      <StatusOrTime {...row} />
    </span>
  );
}

type BodyProps = RowProps & { drop: DropState; title: ReactNode; end: ReactNode };

function CardBody({ summary, drop, title, end }: BodyProps) {
  const { chat, agent, name, drafted } = summary;
  const landsUnpinned = drop.dragging && drop.to !== "pinned";
  const usedTabs = usedTabKinds(chat.tabs);
  const elsewhere = summary.elsewhere ? (
    <HintTooltip label={`On ${summary.elsewhere}`}>
      <LaptopIcon
        aria-label={`On ${summary.elsewhere}`}
        className="ms-auto size-3.5 shrink-0 text-sidebar-muted-foreground/70"
      />
    </HintTooltip>
  ) : null;
  const tabsLine =
    usedTabs.length > 0 ? (
      <span className="mt-0.5 flex h-4 min-w-0 items-center gap-1.5 text-secondary-label">
        <HintTooltip label={tabsSummary(chat.tabs)}>
          <span
            role="img"
            aria-label={tabsSummary(chat.tabs)}
            className="flex shrink-0 items-center gap-1.5"
          >
            {usedTabs.map((kind) => {
              const Icon = TAB_ICONS[kind];
              return <Icon key={kind} aria-hidden className="size-3 shrink-0" />;
            })}
          </span>
        </HintTooltip>
        {elsewhere}
      </span>
    ) : null;
  return (
    <>
      <span className="flex h-5 min-w-0 items-center gap-1.5">
        {drafted ? <DraftPen /> : null}
        <AgentAvatar id={chat.provider} agent={agent} className="size-4 shrink-0" />
        {chat.pinnedAt != null && !landsUnpinned ? (
          <PinIcon
            aria-label="Pinned"
            className="size-3 shrink-0 text-sidebar-muted-foreground/65"
          />
        ) : null}
        <span className="min-w-0 flex-1 truncate text-xs text-secondary-label">{name}</span>
        {end}
      </span>
      <span className="mt-1 flex min-w-0 items-center gap-1.5">
        {title}
        {tabsLine ? null : elsewhere}
      </span>
      {tabsLine}
    </>
  );
}

function SlimBody({ summary, shelf, title, end }: BodyProps) {
  return (
    <>
      <span
        className={cn(
          "flex shrink-0 items-center transition-opacity",
          (!summary.selected || shelf === "settled") &&
            "opacity-40 grayscale group-hover/row:opacity-100 group-hover/row:grayscale-0 group-has-focus-visible/row:opacity-100 group-has-focus-visible/row:grayscale-0",
        )}
      >
        <AgentAvatar id={summary.chat.provider} agent={summary.agent} className="size-4" />
      </span>
      {summary.drafted ? <DraftPen /> : null}
      {title}
      {end}
    </>
  );
}

type RowSurface = "dragging" | "selected" | "drafted" | "plain";

const SURFACE_LOOK: Record<RowSurface, string> = {
  dragging: "surface-glass text-sidebar-foreground",
  selected: "bg-sidebar-row-selected text-sidebar-foreground",
  drafted: cn(DRAFT_SURFACE, "text-sidebar-foreground"),
  plain: "text-sidebar-foreground hover:bg-sidebar-row-hover",
};

function surfaceOf(
  { selected, drafted }: ChatSummary,
  dragging: boolean,
  swept: boolean,
): RowSurface {
  if (dragging) return "dragging";
  if (selected || swept) return "selected";
  return drafted ? "drafted" : "plain";
}

function rowClass(surface: RowSurface, shelf: ChatShelf, working: boolean, renaming: boolean) {
  const quiet = surface === "drafted" || surface === "plain";
  return cn(
    "group/row relative w-full min-w-0 rounded-lg select-none",
    !renaming && "has-focus-visible:ring-2 has-focus-visible:ring-focus-ring",
    SURFACE_LOOK[surface],
    shelf === "settled" && quiet && "[&:not(:hover):not(:focus-within)_*]:text-secondary-label",
    working && surface !== "dragging" && "opacity-70 hover:opacity-100 focus-within:opacity-100",
  );
}

const CARD_LAYOUT =
  "flex w-full min-w-0 flex-col px-(--sidebar-row-content-inset) py-(--sidebar-content-inset) text-left outline-none";
const SLIM_LAYOUT =
  "flex h-9 w-full min-w-0 items-center gap-2.5 px-(--sidebar-row-content-inset) text-left outline-none";

function sweepVerb({ sweep }: ChatDrag, chatId: string): DropVerb | null {
  if (!sweep?.ids.has(chatId)) return null;
  return sweep.action === "unsnooze" ? "wake" : sweep.action;
}

export function ChatRow({
  dragging,
  drag,
  onSelect,
  editor,
  ...row
}: RowProps & {
  dragging: boolean;
  drag: ChatDrag;
  onSelect: (id: string) => void;
  editor: ReturnType<typeof useChatTitles>;
}) {
  const { summary, shelf, now } = row;
  const { chat, selected, titles, status, drafted } = summary;
  const { editing, setEditing, regenerating, regenerate } = editor;
  const renaming = editing === chat.id;
  const busy = regenerating.has(chat.id);
  const startRename = () => setEditing(chat.id);
  const finishRename = (title: string | null) => {
    setEditing(null);
    if (title !== null) renameChatAs(chat.id, title, titles);
  };
  const prefetch = () => {
    if (!chat.loaded) void loadChat(chat.id);
  };

  const sweptVerb = sweepVerb(drag, chat.id);
  const swept = sweptVerb !== null;
  const verb = dragging && drag.from ? dropVerb(drag.from, drag.to) : sweptVerb;
  const drop = { dragging, to: drag.to, verb, swept };
  const recedesWhileWorking = recedes(summary) && status?.kind === "working";
  const card = isCard(shelf);
  const layout = card ? CARD_LAYOUT : SLIM_LAYOUT;
  const Body = card ? CardBody : SlimBody;
  const title = <RowTitle summary={summary} card={card} busy={busy} />;
  return (
    <ChatRowMenu
      chat={chat}
      shelf={shelf}
      now={now}
      titles={titles}
      regenerating={busy}
      onOpen={() => onSelect(chat.id)}
      onRename={startRename}
      onRegenerate={() => regenerate(chat.id)}
    >
      <div
        className={rowClass(
          surfaceOf(summary, dragging, swept),
          shelf,
          recedesWhileWorking,
          renaming,
        )}
      >
        {renaming ? (
          <div className={layout}>
            <Body
              {...row}
              drop={drop}
              title={<TitleInput title={chat.title} onDone={finishRename} />}
              end={null}
            />
          </div>
        ) : (
          <button
            type="button"
            onPointerEnter={prefetch}
            onPointerDown={prefetch}
            onClick={() => {
              prefetch();
              onSelect(chat.id);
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
            className={cn(layout, "cursor-pointer")}
          >
            <Body {...row} drop={drop} title={title} end={<RowEnd {...row} drop={drop} />} />
          </button>
        )}
        {!renaming && !dragging && !drag.sweep ? (
          <RowActions
            chatId={chat.id}
            shelf={shelf}
            drafted={drafted}
            now={now}
            startSweep={drag.startSweep}
          />
        ) : null}
      </div>
    </ChatRowMenu>
  );
}

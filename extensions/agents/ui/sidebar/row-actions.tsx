import { type ReactNode } from "react";
import { AlarmClockIcon, AlarmClockOffIcon, CheckIcon, Undo2Icon, XIcon } from "lucide-react";
import { bringBackChat, settleChat, snoozeChat } from "../../client/chat-actions.ts";
import { discardDraft, pinChat, type Conversation } from "../../client/chat-store.ts";
import { snoozePresets, type ChatShelf } from "../../client/chat-shelves.ts";
import { inNewWindow } from "@otter/otter-web/extension-kit/new-window-click";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuTrigger,
} from "@otter/ui/components/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import type { ChatDrag } from "./use-sidebar-drag";

const ROW_ACTION_SHOWS = "group-hover/row:flex group-has-focus-visible/row:flex";
export const ROW_ACTION =
  "flex h-6 min-w-6 cursor-pointer items-center justify-center gap-1 rounded-md px-1 text-xs text-sidebar-muted-foreground outline-none hover:bg-foreground/[0.08] hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-focus-ring data-popup-open:bg-foreground/[0.08]";

export function RowActions({
  chatId,
  shelf,
  drafted,
  now,
  startSweep,
}: {
  chatId: string;
  shelf: ChatShelf;
  drafted: boolean;
  now: number;
  startSweep: ChatDrag["startSweep"];
}) {
  const card = shelf === "pinned" || shelf === "active";
  return (
    <span
      className={cn(
        "absolute end-1.5 hidden items-center gap-0.5 has-data-popup-open:flex",
        card ? "top-1.5" : "inset-y-0 my-auto h-6",
        ROW_ACTION_SHOWS,
      )}
    >
      {drafted && card ? (
        <HintTooltip label="Discard draft" side="bottom">
          <button
            type="button"
            aria-label="Discard draft"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => discardDraft(chatId)}
            className={ROW_ACTION}
          >
            <XIcon className="size-3.5" />
          </button>
        </HintTooltip>
      ) : null}
      {card ? (
        <DropdownMenu>
          <HintTooltip label="Snooze" side="bottom">
            <DropdownMenuTrigger
              aria-label="Snooze"
              onPointerDown={(e) => e.stopPropagation()}
              className={ROW_ACTION}
            >
              <AlarmClockIcon className="size-3.5" />
            </DropdownMenuTrigger>
          </HintTooltip>
          <DropdownMenuContent align="end">
            {snoozePresets(new Date(now)).map((p) => (
              <DropdownMenuItem
                key={p.id}
                accelerator={p.when}
                onClick={() => void snoozeChat(chatId, p.until)}
              >
                {p.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {card ? (
        <button
          type="button"
          onPointerDown={(e) => startSweep(chatId, "settle", e)}
          onClick={() => void settleChat(chatId)}
          className={ROW_ACTION}
        >
          <CheckIcon className="size-3.5" />
          Settle
        </button>
      ) : (
        <HintTooltip label={shelf === "settled" ? "Unsettle" : "Wake up now"} side="bottom">
          <button
            type="button"
            aria-label={shelf === "settled" ? "Unsettle" : "Wake up now"}
            onPointerDown={(e) =>
              startSweep(chatId, shelf === "settled" ? "unsettle" : "unsnooze", e)
            }
            onClick={() => void bringBackChat(chatId)}
            className={ROW_ACTION}
          >
            {shelf === "settled" ? (
              <Undo2Icon className="size-3.5" />
            ) : (
              <AlarmClockOffIcon className="size-3.5" />
            )}
          </button>
        </HintTooltip>
      )}
    </span>
  );
}

export function ChatRowMenu({
  chat,
  shelf,
  now,
  titles,
  regenerating,
  onOpen,
  onRename,
  onRegenerate,
  children,
}: {
  chat: Conversation;
  shelf: ChatShelf;
  now: number;
  titles: boolean;
  regenerating: boolean;
  onOpen: () => void;
  onRename: () => void;
  onRegenerate: () => void;
  children: ReactNode;
}) {
  const bringBack = () => void bringBackChat(chat.id);
  const pinned = chat.pinnedAt != null;
  return (
    <ContextMenu>
      <ContextMenuTrigger>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onClick={() => inNewWindow(onOpen)}>Open in New Window</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => void pinChat(chat.id, !pinned)}>
          {pinned ? "Unpin" : "Pin"}
        </ContextMenuItem>
        {shelf === "snoozed" ? (
          <ContextMenuItem onClick={bringBack}>Wake up now</ContextMenuItem>
        ) : null}
        {shelf === "settled" ? (
          <ContextMenuItem onClick={bringBack}>Unsettle</ContextMenuItem>
        ) : null}
        <ContextMenuSub label={shelf === "snoozed" ? "Snooze until" : "Snooze"}>
          {snoozePresets(new Date(now)).map((p) => (
            <ContextMenuItem
              key={p.id}
              accelerator={p.when}
              onClick={() => void snoozeChat(chat.id, p.until)}
            >
              {p.label}
            </ContextMenuItem>
          ))}
        </ContextMenuSub>
        {shelf === "settled" ? null : (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={() => void settleChat(chat.id)}>Settle</ContextMenuItem>
          </>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem onClick={onRename}>Rename</ContextMenuItem>
        {titles && chat.sessionId ? (
          <ContextMenuItem disabled={regenerating} onClick={onRegenerate}>
            {regenerating ? "Regenerating…" : "Regenerate title"}
          </ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}

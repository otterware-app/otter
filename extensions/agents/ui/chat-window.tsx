import { useEffect, useRef, type RefObject } from "react";
import { AlarmClockIcon, CheckIcon, Maximize2Icon, MinusIcon } from "lucide-react";
import { AgentAvatar } from "./agent-providers";
import { Notch } from "./agent-corner";
import { ChatContextButton } from "./chat-context-panel";
import type { MailChatContext } from "../client/chat-context.ts";
import { isBlank, openChatTab, useChats, watchChat } from "../client/chat-store.ts";
import { SnoozeMenu } from "./chat-shelve-actions";
import { settleChat } from "../client/chat-actions.ts";
import { ChatSwitcherItems } from "./chat-switcher";
import { ChatTitle, TitleMenuButton } from "./chat-title";
import { ChatView } from "./chat-view";
import { features } from "@otter/otter-web/extension-kit/features";
import { isOverlayOpen } from "@otter/otter-web/extension-kit/keybindings/targets";
import { ShortcutText } from "@otter/otter-web/extension-kit/keybindings/store";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { IconButton } from "@otter/ui/components/button";
import type { ChatChange } from "../client/api.ts";
import { openClawAgentId } from "../client/agent-providers.ts";
import { useWindowSize } from "./window/use-window-size";
import { useWindowMotion } from "./window/use-window-motion";

export function ChatWindow({
  context,
  onClearQuote,
  onOpenChange,
  onOpenWorkspace,
  onOpenTask,
  onMinimize,
  onShelve,
  onNewChat,
  onOpenAgents,
  inputRef,
  animationMs,
  closing,
}: {
  context: MailChatContext;
  onClearQuote: () => void;
  onOpenChange: (change: ChatChange) => Promise<void>;
  onOpenWorkspace: (chatId: string) => void;
  onOpenTask: (key: string) => void;
  onMinimize: () => void;
  onShelve: () => void;
  onNewChat: () => void;
  onOpenAgents: () => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /** Opening and closing take this long: the panel animation setting, or 0 without motion. */
  animationMs: number;
  /** Shrinking back into the agent's button, before it unmounts. */
  closing: boolean;
}) {
  const activeId = useChats((s) => s.activeId);
  const ownerId = useChats((s) => s.owner?.id);
  const active = useChats((s) => s.conversations.find((c) => c.id === s.activeId));
  const blank = !active || isBlank(active);

  // Closing, it lets go at once: the Agent space it may be closing for watches the chat next.
  useEffect(() => {
    if (closing) return;
    watchChat(activeId);
    return () => watchChat(null);
  }, [activeId, closing]);
  const idleInputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [inputRef]);

  const panelRef = useRef<HTMLDivElement>(null);
  const { size, startResize, resizeWithKeys } = useWindowSize(panelRef);
  const notchRef = useWindowMotion(panelRef, closing, animationMs);

  const switcher = <ChatSwitcherItems onNewChat={onNewChat} onOpenAgents={onOpenAgents} />;

  return (
    <>
      <Notch ref={notchRef} />
      <div
        ref={panelRef}
        style={
          size
            ? {
                width: `min(${size.width}px, calc(100% - 1.5rem))`,
                height: `min(${size.height}px, calc(100% - 5.5rem))`,
              }
            : undefined
        }
        inert={closing}
        // The frame's own palette: it sits in a notch of the frame, as the sidebar does.
        data-app-sidebar=""
        role="region"
        aria-label="Agent"
        data-tour="agent"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            if (!e.defaultPrevented && !isOverlayOpen()) {
              e.preventDefault();
              onMinimize();
            }
            e.stopPropagation();
            return;
          }
          // The mail's one-key shortcuts don't act from in here; ⌘ and Ctrl ones do.
          if (!e.metaKey && !e.ctrlKey && !e.altKey) e.stopPropagation();
        }}
        className="absolute right-1 bottom-1 z-40 h-[min(38rem,calc(100%-5.5rem))] w-[min(25rem,calc(100%-1.5rem))] text-sidebar-foreground in-data-window-glass:right-3 in-data-window-glass:bottom-3"
      >
        {/* In the gap round it, outside the clip of its rounded corners. */}
        <button
          type="button"
          aria-label="Resize agent width"
          className="absolute inset-y-3 -left-1 z-20 w-2 touch-none cursor-ew-resize rounded-full outline-none hover:bg-input focus-visible:bg-focus-ring"
          onPointerDown={(event) => startResize(event, "width")}
          onKeyDown={(event) => resizeWithKeys(event, "width")}
        />
        <button
          type="button"
          aria-label="Resize agent height"
          className="absolute inset-x-3 -top-1 z-20 h-2 touch-none cursor-ns-resize rounded-full outline-none hover:bg-input focus-visible:bg-focus-ring"
          onPointerDown={(event) => startResize(event, "height")}
          onKeyDown={(event) => resizeWithKeys(event, "height")}
        />
        <button
          type="button"
          aria-label="Resize agent"
          className="absolute -top-1 -left-1 z-30 size-5 touch-none cursor-nwse-resize rounded-tl-xl outline-none focus-visible:bg-focus-ring"
          onPointerDown={(event) => startResize(event, "both")}
          onKeyDown={(event) => resizeWithKeys(event, "both")}
        />
        <div className="flex size-full flex-col overflow-hidden rounded-xl bg-sidebar-surface in-data-window-glass:sidebar-glass">
          <div className="relative flex h-11 shrink-0 items-center gap-1.5 border-b border-border/60 ps-3.5 pe-1.5">
            {active && !blank ? (
              <AgentAvatar id={active.provider} agent={openClawAgentId(active.sessionId)} />
            ) : (
              <AgentAvatar />
            )}
            {active && !blank ? (
              <ChatTitle
                chat={active}
                className="text-sm font-medium text-foreground font-reading"
                menu={switcher}
              />
            ) : (
              <span className="flex min-w-0 flex-1">
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <TitleMenuButton className="text-sm font-medium text-foreground font-reading" />
                    }
                  >
                    New chat
                  </DropdownMenuTrigger>
                  <DropdownMenuContent>{switcher}</DropdownMenuContent>
                </DropdownMenu>
              </span>
            )}
            {active && !blank ? (
              <ChatContextButton
                convo={active}
                onOpenTask={onOpenTask}
                // What it opens shows in the workspace, beside the chat.
                onOpen={(tab) => {
                  if (tab.ref.kind === "page" && !features.browser) {
                    window.open(tab.ref.url, "_blank", "noopener");
                    return;
                  }
                  openChatTab(activeId, tab.ref, tab.title, { id: tab.id });
                  onOpenWorkspace(activeId);
                }}
              />
            ) : null}
            <HintTooltip
              label="Minimize"
              hint={<ShortcutText command="agent.toggle" />}
              side="bottom"
            >
              <IconButton label="Minimize" onClick={onMinimize}>
                <MinusIcon className="size-4" />
              </IconButton>
            </HintTooltip>
            <HintTooltip
              label="Open in workspace"
              hint={<ShortcutText command="agent.openWorkspace" />}
              side="bottom"
            >
              <IconButton label="Open in workspace" onClick={() => onOpenWorkspace(activeId)}>
                <Maximize2Icon className="size-4" />
              </IconButton>
            </HintTooltip>
            {active && !blank ? (
              <>
                <SnoozeMenu chatId={activeId} side="bottom" onDone={onShelve}>
                  <IconButton label="Snooze">
                    <AlarmClockIcon className="size-4" />
                  </IconButton>
                </SnoozeMenu>
                <HintTooltip
                  label="Settle"
                  hint={<ShortcutText command="agent.settle" />}
                  side="bottom"
                >
                  <IconButton
                    label="Settle"
                    onClick={() => {
                      void settleChat(activeId);
                      onShelve();
                    }}
                  >
                    <CheckIcon className="size-4" />
                  </IconButton>
                </HintTooltip>
              </>
            ) : null}
          </div>
          {activeId ? (
            <ChatView
              key={JSON.stringify([ownerId, activeId])}
              compact
              chatId={activeId}
              context={context}
              onClearQuote={onClearQuote}
              inputRef={closing ? idleInputRef : inputRef}
              onOpenChange={onOpenChange}
            />
          ) : null}
        </div>
      </div>
    </>
  );
}

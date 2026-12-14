import { useEffect, useRef, type RefObject } from "react";
import { ArrowRightIcon } from "lucide-react";
import { AgentAvatar } from "./agent-providers";
import { ChatContextButton } from "./chat-context-panel";
import type { MailChatContext } from "../client/chat-context.ts";
import { isBlank, openChatTab, useChats, watchChat } from "../client/chat-store.ts";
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
import { Button } from "@otter/ui/components/button";
import type { ChatChange } from "../client/api.ts";
import { openClawAgentId } from "../client/agent-providers.ts";

export function AgentPanel({
  context,
  onClearQuote,
  onOpenChange,
  onOpenWorkspace,
  onOpenTask,
  onClose,
  onNewChat,
  onOpenAgents,
  inputRef,
  closing,
}: {
  context: MailChatContext;
  onClearQuote: () => void;
  onOpenChange: (change: ChatChange) => Promise<void>;
  onOpenWorkspace: (chatId: string) => void;
  onOpenTask: (key: string) => void;
  onClose: () => void;
  onNewChat: () => void;
  onOpenAgents: () => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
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
    if (closing) return;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [inputRef, closing]);

  const switcher = (
    <ChatSwitcherItems onNewChat={onNewChat} onOpenAgents={onOpenAgents} onClose={onClose} />
  );

  return (
    <div
      role="region"
      aria-label="Agent"
      data-tour="agent"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          if (!e.defaultPrevented && !isOverlayOpen()) {
            e.preventDefault();
            onClose();
          }
          e.stopPropagation();
          return;
        }
        // The mail's one-key shortcuts don't act from in here; ⌘ and Ctrl ones do.
        if (!e.metaKey && !e.ctrlKey && !e.altKey) e.stopPropagation();
      }}
      className="flex h-full min-w-0 flex-col overflow-hidden rounded-xl"
    >
      <div className="relative flex h-13 shrink-0 items-center gap-1.5 ps-4 pe-2">
        {active && !blank ? (
          <AgentAvatar id={active.provider} agent={openClawAgentId(active.sessionId)} />
        ) : (
          <AgentAvatar />
        )}
        {active && !blank ? (
          <ChatTitle
            chat={active}
            className="text-md font-semibold text-foreground font-reading margin:font-medium"
            menu={switcher}
          />
        ) : (
          <span className="flex min-w-0 flex-1">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <TitleMenuButton className="text-md font-semibold text-foreground font-reading margin:font-medium" />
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
          label="Open in Agents"
          hint={<ShortcutText command="agent.openWorkspace" />}
          side="bottom"
        >
          <Button
            variant="ghost-muted"
            size="sm"
            className="rounded-pill text-xs font-medium"
            onClick={() => onOpenWorkspace(activeId)}
          >
            Open in Agents
            <ArrowRightIcon />
          </Button>
        </HintTooltip>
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
  );
}

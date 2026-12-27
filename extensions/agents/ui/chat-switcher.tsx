import { AlarmClockIcon, CheckIcon, PlusIcon } from "lucide-react";

import { AgentAvatar } from "./agent-providers";
import { AgentIcon } from "@otter/otter-web/extension-kit/shell/agent-icon";
import { StatusDot } from "./agent-button";
import { useAutoSettleDays } from "../client/auto-settle.ts";
import { settleChat, snoozeChat } from "../client/chat-actions.ts";
import { isBlank, showChat, useChats, type Conversation } from "../client/chat-store.ts";
import { openChats, useChatStatus } from "../client/chat-list.ts";
import { snoozePresets, useNow } from "../client/chat-shelves.ts";
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
} from "@otter/ui/components/dropdown-menu";
import { openClawAgentId } from "../client/agent-providers.ts";

/** The agent panel's title menu: the active chats to switch to, a new one, or all of them. */
export function ChatSwitcherItems({
  onNewChat,
  onOpenAgents,
  onClose,
}: {
  onNewChat: () => void;
  onOpenAgents: () => void;
  onClose: () => void;
}) {
  const conversations = useChats((s) => s.conversations);
  const runs = useChats((s) => s.runs);
  const background = useChats((s) => s.background);
  const approvals = useChats((s) => s.approvals);
  const questions = useChats((s) => s.questions);
  const activeId = useChats((s) => s.activeId);
  const active = conversations.find((c) => c.id === activeId);
  const now = useNow(30_000);
  const autoSettleDays = useAutoSettleDays();
  const open = openChats(
    { conversations, runs, background, approvals, questions },
    now,
    autoSettleDays,
  );
  return (
    <>
      {active && !isBlank(active) ? (
        <>
          <DropdownMenuItem
            icon={<CheckIcon />}
            onClick={() => {
              void settleChat(active.id);
              onClose();
            }}
          >
            Settle
          </DropdownMenuItem>
          <DropdownMenuSub label="Snooze" icon={<AlarmClockIcon />}>
            {snoozePresets(new Date(now)).map((preset) => (
              <DropdownMenuItem
                key={preset.id}
                accelerator={preset.when}
                onClick={() => {
                  void snoozeChat(active.id, preset.until);
                  onClose();
                }}
              >
                {preset.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSub>
          <DropdownMenuSeparator />
        </>
      ) : null}
      {open.length > 0 ? <DropdownMenuLabel>Active</DropdownMenuLabel> : null}
      {open.map((c) => (
        <SwitcherItem key={c.id} convo={c} current={c.id === activeId} />
      ))}
      {open.length > 0 ? <DropdownMenuSeparator /> : null}
      <DropdownMenuItem icon={<PlusIcon />} onClick={onNewChat}>
        New chat
      </DropdownMenuItem>
      <DropdownMenuItem icon={<AgentIcon className="size-4" />} onClick={onOpenAgents}>
        All chats
      </DropdownMenuItem>
    </>
  );
}

function SwitcherItem({ convo, current }: { convo: Conversation; current: boolean }) {
  const status = useChatStatus(convo.id);
  return (
    <DropdownMenuItem
      icon={
        <AgentAvatar
          id={convo.provider}
          agent={openClawAgentId(convo.sessionId)}
          className="size-4"
        />
      }
      onClick={() => showChat(convo.id)}
      className="max-w-80"
    >
      <span className="flex w-full min-w-0 items-center gap-2">
        <span className="min-w-0 truncate">{convo.title}</span>
        {status ? <StatusDot status={status} /> : null}
        {current ? <CheckIcon className="ms-auto size-3.5 text-foreground" /> : null}
      </span>
    </DropdownMenuItem>
  );
}

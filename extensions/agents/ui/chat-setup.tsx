import { useState } from "react";
import { AgentFace, providerSummary } from "./agent-providers";
import {
  canReconnect,
  reconnectChat,
  reconnectTargets,
  useChats,
  type Conversation,
} from "../client/chat-store.ts";
import { AgentIcon } from "@otter/otter-web/extension-kit/shell/agent-icon";
import { useOtterAccount } from "@otter/client/otter-account";
import { toast } from "@otter/ui/components/toast";
import { Button } from "@otter/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { isProviderUsable, kindList, type ChatProvider } from "../client/agent-providers.ts";
import { appApi } from "@otter/otter-web/extension-kit/app-api";
import { useUpdateAgents } from "../client/agent-settings.ts";

export function ChatSetup({ chat }: { chat: ChatProvider }) {
  const updateSettings = useUpdateAgents();
  const otter = useOtterAccount();
  const signedOut = otter !== null && !otter.user;
  const setupSummary = providerSummary(chat.provider);
  const fallback = chat.state?.providers.find(
    (p) => p.id !== chat.id && isProviderUsable(p) && p.checkedAt !== null,
  );
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
      {chat.provider ? (
        <>
          <AgentFace provider={chat.provider} className="mb-1 size-6" />
          <span className="text-sm font-medium text-foreground font-reading">
            {chat.name}: {setupSummary.headline}
          </span>
          {setupSummary.detail ? (
            <span className="text-sm text-muted-foreground">{setupSummary.detail}</span>
          ) : null}
        </>
      ) : signedOut ? (
        <>
          <AgentIcon className="mb-1 size-6 text-muted-foreground" />
          <span className="text-sm font-medium text-foreground font-reading">
            Sign in to chat with your agents
          </span>
          <span className="max-w-80 text-sm text-pretty text-muted-foreground">
            Your agents and chats are in your Otter account, the same on every device.
          </span>
        </>
      ) : (
        <>
          <AgentIcon className="mb-1 size-6 text-muted-foreground" />
          <span className="text-sm font-medium text-foreground font-reading">
            Add an agent to chat with
          </span>
          <span className="max-w-80 text-sm text-pretty text-muted-foreground">
            Connect {kindList(chat.state?.kinds ?? [])} in Settings → Agents. Add as many as you
            work with.
          </span>
        </>
      )}
      <div className="mt-1 flex items-center gap-2">
        <Button
          size="sm"
          onClick={() =>
            void appApi.openSettings(
              signedOut && !chat.provider
                ? { pane: "accounts", item: "otter" }
                : { pane: "agents", item: chat.provider?.id },
            )
          }
        >
          {chat.provider ? "Open Settings" : signedOut ? "Sign in" : "Add agent"}
        </Button>
        {fallback ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => updateSettings({ selected: fallback.id })}
          >
            Use {fallback.name}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function RemovedAgent({ convo, chat }: { convo: Conversation; chat: ChatProvider }) {
  const providers = chat.state?.providers ?? [];
  const reconnectable = useChats((s) => canReconnect(s, convo, providers));
  const gateways = reconnectTargets(providers);
  const [connecting, setConnecting] = useState(false);
  const reconnect = (gateway: (typeof gateways)[number]) => {
    setConnecting(true);
    reconnectChat(convo.id, gateway)
      .catch((error: unknown) =>
        toast.error(error instanceof Error ? error.message : "Couldn't reconnect this chat."),
      )
      .finally(() => setConnecting(false));
  };
  return (
    <div className="flex shrink-0 flex-col items-center gap-2 px-6 pb-4 pt-2 text-center text-body text-muted-foreground">
      This chat&apos;s agent was removed.
      {!reconnectable ? null : gateways.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="sm" disabled={connecting} />}>
            {connecting ? "Reconnecting…" : "Reconnect agent"}
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuLabel>The OpenClaw gateway this chat ran on</DropdownMenuLabel>
            {gateways.map((gateway) => (
              <DropdownMenuItem key={gateway.id} onClick={() => reconnect(gateway)}>
                <AgentFace provider={gateway} className="size-4" />
                {gateway.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <>
          <span>Connect the OpenClaw gateway this chat ran on, then come back here.</span>
          <Button size="sm" onClick={() => void appApi.openSettings({ pane: "agents" })}>
            Open Settings
          </Button>
        </>
      )}
    </div>
  );
}

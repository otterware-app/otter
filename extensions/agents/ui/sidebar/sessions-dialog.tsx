import { useState } from "react";
import { AgentAvatar } from "../agent-providers";
import { useAgentSessions } from "../../client/agent-sessions.ts";
import { openClawAgentId } from "../../client/agent-providers.ts";
import { shortAgo, useNow } from "../../client/chat-shelves.ts";
import { openServerSession } from "../../client/chat-store.ts";
import { Dialog } from "@otter/ui/components/dialog";
import { SearchField } from "@otter/ui/components/search-field";
import { Switch } from "@otter/ui/components/switch";

/** Chats the agents keep that aren't here yet, to open as chats. */
export function SessionsDialog({
  onClose,
  onSelect,
}: {
  onClose: () => void;
  onSelect: (chatId: string) => void;
}) {
  const now = useNow(60_000);
  const [query, setQuery] = useState("");
  const [everywhere, setEverywhere] = useState(false);
  const { sections, pending, failed, hasMore } = useAgentSessions(query, everywhere);
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      size="large"
      title="On your agents"
      description="Chats your agents keep that aren't here yet. Open one to go on with it here."
    >
      <SearchField
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search"
        aria-label="Search your agents' chats"
      />
      {hasMore ? (
        <label className="flex items-center justify-between gap-3 text-muted-foreground">
          Include chats from other apps
          <Switch checked={everywhere} onCheckedChange={setEverywhere} />
        </label>
      ) : null}
      {sections.map(({ agent, data }) => (
        <section key={agent.id} aria-label={agent.name} className="flex flex-col">
          <h3 className="flex items-center gap-1.5 pb-1 text-xs font-medium text-muted-foreground">
            <AgentAvatar id={agent.id} agent={null} className="size-3.5" />
            {agent.name}
          </h3>
          {data.map((session) => (
            <button
              key={session.id}
              type="button"
              onClick={() => {
                const chat = openServerSession(session, agent.id, agent.name);
                onClose();
                if (chat) onSelect(chat);
              }}
              className="-mx-2 flex min-w-0 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left outline-none hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <AgentAvatar
                id={agent.id}
                agent={openClawAgentId(session.id)}
                className="size-4 shrink-0"
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-foreground">
                  {session.title ?? session.preview ?? "Untitled chat"}
                </span>
                {session.title && session.preview ? (
                  <span className="truncate text-xs text-muted-foreground">{session.preview}</span>
                ) : null}
              </span>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {shortAgo(session.lastActive, now)}
              </span>
            </button>
          ))}
        </section>
      ))}
      {failed.length > 0 ? (
        <p role="status" className="text-muted-foreground">
          Couldn't ask {failed.join(", ")}. Check the connection in Settings → Agents.
        </p>
      ) : null}
      {sections.length === 0 && failed.length === 0 ? (
        <p role="status" className="py-6 text-center text-muted-foreground">
          {pending ? "Looking…" : query ? "No chats found" : "Every chat your agents keep is here."}
        </p>
      ) : null}
    </Dialog>
  );
}

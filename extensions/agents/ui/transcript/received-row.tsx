import { ClockIcon, MessagesSquareIcon } from "lucide-react";
import { ChatMarkdown } from "@otter/otter-web/extension-kit/shell/markdown";
import { Dialog } from "@otter/ui/components/dialog";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { useAgentProviders } from "../../client/agent-providers.ts";
import type { AgentId } from "../../client/api.ts";
import type { ReceivedItem } from "../../client/chat-runs.ts";
import { senderName, useSourceChat } from "../../client/transcript.ts";

export type Source = {
  provider: AgentId;
  /** Opens another chat; absent where there's nowhere to open it. */
  onShowChat?: (chatId: string) => void;
};

/** Who something is from: a link to their chat when it's one of yours. */
export function SourceLabel({
  label,
  sessionId,
  source: { provider, onShowChat },
}: {
  label: string;
  sessionId?: string;
  source: Source;
}) {
  const chat = useSourceChat(provider, sessionId);
  if (!chat || !onShowChat) return <span className="min-w-0 truncate">{label}</span>;
  return (
    <HintTooltip label={`Open “${chat.title}”`}>
      <button
        type="button"
        onClick={() => onShowChat(chat.id)}
        className="min-w-0 cursor-pointer truncate rounded-sm underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        {label}
      </button>
    </HintTooltip>
  );
}

/**
 * What another chat or a scheduled task sent the agent: one line, which opens in a dialog. It isn't
 * your message, so it isn't on your side.
 */
export function ReceivedRow({
  item: { sender, text },
  source,
}: {
  item: ReceivedItem;
  source: Source;
}) {
  const agents = useAgentProviders().data;
  const Icon = sender.scheduled ? ClockIcon : MessagesSquareIcon;
  const label = senderName(sender, source.provider, agents);
  return (
    <div className="my-1 flex min-w-0 max-w-full items-center gap-1.5 self-start rounded-2xl border border-border/60 px-3 text-sm text-muted-foreground">
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="flex max-w-1/2 shrink-0 py-1.5">
        <SourceLabel label={label} sessionId={sender.sessionId} source={source} />
      </span>
      {text ? (
        <Dialog
          size="large"
          title={label}
          trigger={
            <button
              type="button"
              aria-label={`Read the message: ${text.slice(0, 200)}`}
              className="min-w-0 flex-1 cursor-pointer truncate rounded-md py-1.5 text-left text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring/70"
            >
              {text}
            </button>
          }
        >
          <div className="select-text pb-1">
            <ChatMarkdown text={text} />
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}

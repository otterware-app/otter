import { useEffect, useState } from "react";
import { MessageScroller, useMessageScroller } from "@shadcn/react/message-scroller";
import { GitForkIcon } from "lucide-react";
import { WorkLog } from "./work-log";
import { findTokenRanges, messageTokens } from "@otter/shared/chat-search";
import { retryTurn, useChats, type ChatTurn } from "../../client/chat-store.ts";
import { layoutReplies } from "../../client/chat-runs.ts";
import { transcriptRows } from "../../client/transcript.ts";
import { IconButton } from "@otter/ui/components/button";
import { ChatMarkdown } from "@otter/otter-web/extension-kit/shell/markdown";
import { ChatChanges } from "./chat-changes";
import { HintTooltip } from "@otter/ui/components/tooltip";
import type { ChatChange } from "../../client/api.ts";
import {
  DetachedRow,
  DeliveryRow,
  ErrorRow,
  SilentRow,
  ThinkingRow,
  WorkFoldRow,
  WorkingRow,
} from "./run-status";
import { MessageTime, CopyMessageButton } from "./message-actions";
import { ReceivedRow, type Source } from "./received-row";
import { UserMessage } from "./user-message";

/** Marks the query's words in a message, as T3 Code's find does for a search result. */
function highlightFound(turnId: string, query: string): (() => void) | undefined {
  const message = document.querySelector(`[data-message-id="${CSS.escape(turnId)}"]`);
  if (!message || !("highlights" in CSS)) return;
  const tokens = messageTokens(query);
  const ranges: Range[] = [];
  const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (const { start, end } of findTokenRanges(node.textContent ?? "", tokens)) {
      const range = new Range();
      range.setStart(node, start);
      range.setEnd(node, end);
      ranges.push(range);
    }
  }
  const highlight = new Highlight(...ranges);
  CSS.highlights.set("chat-found", highlight);
  return () => {
    if (CSS.highlights.get("chat-found") === highlight) CSS.highlights.delete("chat-found");
  };
}

export function ChatTranscript({
  turns,
  streaming,
  waiting,
  asking,
  detached,
  providerName,
  source,
  onOpenFile,
  loadImage,
  onOpenContext,
  onOpenChange,
  onFork,
}: {
  turns: ChatTurn[];
  streaming: boolean;
  /** What the run in flight, handed off to subagents, waits on: "Waiting · Research pricing". */
  waiting?: string;
  /** The run in flight waits on an approval or an answer from you. */
  asking: boolean;
  detached: boolean;
  providerName: string;
  source: Source;
  onOpenFile: (href: string) => void;
  loadImage: (href: string) => Promise<string>;
  onOpenContext: (item: { title: string; target: ChatChange["target"] }) => void;
  onOpenChange: (change: ChatChange) => Promise<void>;
  /** Forks the chat after this reply; absent when the agent can't. */
  onFork?: (turnId: string) => void;
}) {
  const [expandedFolds, setExpandedFolds] = useState<Set<string>>(() => new Set());
  const { scrollToEnd, scrollToMessage } = useMessageScroller();
  const found = useChats((s) => s.found);
  const retryable = useChats((s) => s.retries[turns[turns.length - 1]?.id ?? ""] !== undefined);
  const layouts = layoutReplies(turns, { streaming, asking, waiting: Boolean(waiting) });
  const foundHere = found && turns.some((turn) => turn.id === found.turnId) ? found : null;
  // A match can be in the work a run folds away: open it before the jump below.
  const [unfoldedFor, setUnfoldedFor] = useState<typeof foundHere>(null);
  if (foundHere && unfoldedFor !== foundHere) {
    setUnfoldedFor(foundHere);
    const fold = layouts.get(foundHere.turnId)?.foldedUnder;
    if (fold) setExpandedFolds((prev) => new Set(prev).add(fold));
  }
  const sent = turns.filter((turn) => turn.role === "user").length;
  useEffect(() => {
    scrollToEnd();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Each message sent jumps to the end, even scrolled up.
  }, [sent, scrollToEnd]);
  // After the jump to the end above, so a chat opened from a search lands on its message.
  useEffect(() => {
    if (!foundHere) return;
    scrollToMessage(foundHere.turnId, { align: "center" });
    return highlightFound(foundHere.turnId, foundHere.query);
  }, [foundHere, scrollToMessage]);
  const toggleFold = (id: string) =>
    setExpandedFolds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const rows = transcriptRows(turns, layouts, {
    streaming,
    detached,
    retryable,
    expanded: expandedFolds,
  });
  return rows.map((row) => {
    const turn = row.turn;
    if (row.kind === "message") {
      return <UserMessage key={turn.id} row={row} onOpenContext={onOpenContext} />;
    }
    const { layout, live, work: shown, answer } = row;
    const fold = layout?.fold;
    return (
      <MessageScroller.Item key={turn.id} messageId={turn.id}>
        <div className="flex flex-col">
          <DeliveryRow turn={turn} source={source} />
          {row.request ? <ReceivedRow item={row.request} source={source} /> : null}
          {row.working ? (
            <WorkingRow startedAt={turn.startedAt} compacting={false} waiting={waiting} />
          ) : null}
          {fold ? (
            <WorkFoldRow
              label={fold.label}
              at={fold.at}
              expanded={expandedFolds.has(fold.id)}
              onToggle={() => toggleFold(fold.id)}
            />
          ) : null}
          {shown.length > 0 ? (
            <WorkLog
              items={shown}
              live={live}
              stepping={layout?.stepping}
              source={source}
              onOpenFile={onOpenFile}
              loadImage={loadImage}
            />
          ) : null}
          {layout?.thinking ? <ThinkingRow /> : null}
          {answer ? (
            <div className="group min-w-0 px-1 py-2">
              <div data-cite-source className="font-reading">
                <ChatMarkdown text={answer} onOpenFile={onOpenFile} loadImage={loadImage} />
              </div>
              <div className="mt-1 flex items-center">
                <MessageTime at={turn.finishedAt ?? turn.startedAt} />
                <CopyMessageButton text={answer} />
                {onFork && !streaming ? (
                  <HintTooltip label="Fork conversation">
                    <IconButton
                      label="Fork conversation"
                      size="icon-xs"
                      className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                      onClick={() => onFork(turn.id)}
                    >
                      <GitForkIcon className="size-3.5" />
                    </IconButton>
                  </HintTooltip>
                ) : null}
              </div>
            </div>
          ) : null}
          {layout?.silent && !row.detached ? <SilentRow /> : null}
          {row.detached ? <DetachedRow providerName={providerName} /> : null}
          {turn.error ? (
            <ErrorRow
              message={turn.error}
              providerName={providerName}
              onRetry={row.retry ? () => retryTurn(turn.id) : undefined}
            />
          ) : null}
          {row.showsChanges && turn.changes ? (
            <ChatChanges changes={turn.changes} onOpen={onOpenChange} />
          ) : null}
          {turn.forked ? (
            <div className="flex items-center gap-3 py-4 text-xs text-muted-foreground">
              <div className="h-px flex-1 bg-border" />
              <span className="flex items-center gap-1.5 rounded-pill border px-3 py-1">
                <GitForkIcon className="size-3.5" />
                Forked from conversation
              </span>
              <div className="h-px flex-1 bg-border" />
            </div>
          ) : null}
        </div>
      </MessageScroller.Item>
    );
  });
}

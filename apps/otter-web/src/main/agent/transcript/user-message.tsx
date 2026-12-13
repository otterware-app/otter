import { MessageScroller } from "@shadcn/react/message-scroller";
import { AudioLinesIcon } from "lucide-react";
import { CompactionRow } from "./work-log";
import type { ContextMeta } from "@otter/client/agents/chat-context";
import { contextLabel } from "@otter/client/agents/transcript";
import { SentAttachments } from "../chat-attachments";
import { IntentMarker } from "../chat-queue";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import type { ChatChange } from "@otter/client/agents/api";
import type { MessageRow } from "@otter/client/agents/transcript";
import { SkillBadge, ContextKindIcon } from "../message-context";
import { MessageTime, CopyMessageButton } from "./message-actions";
import { WorkingRow } from "./run-status";

function ContextRecap({
  context,
  onOpen,
}: {
  context: ContextMeta;
  onOpen: (item: { title: string; target: ChatChange["target"] }) => void;
}) {
  const label = contextLabel(context);
  const items = context.items ?? [];
  const chipClass =
    "flex max-w-64 items-center gap-1.5 rounded-sm border border-border px-2 py-0.5 text-2xs font-medium text-muted-foreground";
  return (
    <div className="mb-1 flex justify-end">
      {items.length === 1 ? (
        <button
          type="button"
          onClick={() => onOpen(items[0])}
          title={items[0].title}
          aria-label={`Open context: ${items[0].title}`}
          className={`${chipClass} cursor-pointer hover:bg-accent-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring`}
        >
          <ContextKindIcon kind={context.kind} className="size-3 shrink-0" />
          <span className="min-w-0 truncate">{label}</span>
        </button>
      ) : items.length > 1 ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            className={`${chipClass} cursor-pointer hover:bg-accent-surface hover:text-foreground`}
            aria-label={`Open ${label}`}
          >
            <ContextKindIcon kind={context.kind} className="size-3 shrink-0" />
            <span>{label}</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {items.map((item) => (
              <DropdownMenuItem key={JSON.stringify(item)} onClick={() => onOpen(item)}>
                {item.title}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <span className={chipClass}>
          <ContextKindIcon kind={context.kind} className="size-3 shrink-0" />
          <span className="min-w-0 truncate">{label}</span>
        </span>
      )}
    </div>
  );
}

export function UserMessage({
  row,
  onOpenContext,
}: {
  row: MessageRow;
  onOpenContext: (item: { title: string; target: ChatChange["target"] }) => void;
}) {
  const { turn, waiting, compaction } = row;
  return (
    <MessageScroller.Item messageId={turn.id}>
      {compaction ? <CompactionRow output={compaction.output} live={false} /> : null}
      {waiting ? <WorkingRow startedAt={row.runStartedAt} compacting /> : null}
      <div className="group flex flex-col items-end gap-1 py-3">
        {row.steered ? <IntentMarker intent={row.steered} /> : null}
        {turn.context ? <ContextRecap context={turn.context} onOpen={onOpenContext} /> : null}
        <div
          className={cn(
            "relative max-w-[80%] select-text whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-sm leading-relaxed wrap-anywhere",
            waiting
              ? "border border-dashed border-muted-foreground/40 text-muted-foreground"
              : "bg-message text-message-foreground",
          )}
        >
          {turn.skill ? (
            <span className="mb-1 mr-1.5 inline-flex align-middle">
              <SkillBadge name={turn.skill} onAccent />
            </span>
          ) : null}
          {turn.attachments ? <SentAttachments attachments={turn.attachments} /> : null}
          {turn.citations?.map((citation, at) => (
            // oxlint-disable-next-line react/no-array-index-key -- A sent message's citations never change.
            <div key={at} className="mb-2">
              <div className="line-clamp-3 border-l-2 border-message-foreground/25 pl-2.5 text-message-foreground/70">
                {citation.text}
              </div>
              {citation.comment ? <div className="mt-1">{citation.comment}</div> : null}
            </div>
          ))}
          {turn.text}
        </div>
        <div className="flex items-center">
          {turn.spoken ? (
            <HintTooltip label="Said in a call">
              <AudioLinesIcon
                aria-label="Said in a call"
                className="mx-1 size-3.5 text-muted-foreground"
              />
            </HintTooltip>
          ) : null}
          <MessageTime at={turn.startedAt} />
          {turn.text ? <CopyMessageButton text={turn.text} /> : null}
        </div>
      </div>
    </MessageScroller.Item>
  );
}

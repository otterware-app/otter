import { type ReactNode } from "react";
import {
  BrainIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  ClockIcon,
  Minimize2Icon,
  RotateCcwIcon,
  SendIcon,
} from "lucide-react";
import { type ChatTurn } from "../../client/chat-store.ts";
import { formatDuration, NO_REPLY } from "../../client/chat-runs.ts";
import { deliveryLabel, isScheduled } from "../../client/transcript.ts";
import { Button } from "@otter/ui/components/button";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { useNow } from "../../client/chat-shelves.ts";
import { MessageTime } from "./message-actions";
import { SourceLabel, type Source } from "./received-row";

export function DeliveryRow({ turn, source }: { turn: ChatTurn; source: Source }) {
  const delivered = turn.delivered;
  const label = deliveryLabel(turn);
  if (!delivered || !label) return null;
  const Icon = isScheduled(delivered) ? ClockIcon : SendIcon;
  const row = (
    <div className="flex min-w-0 items-center gap-1.5 px-1 pt-2 text-xs text-muted-foreground">
      <Icon className="size-3.5 shrink-0" />
      <SourceLabel
        label={label}
        sessionId={delivered.kind === "message" ? delivered.sessionId : undefined}
        source={source}
      />
    </div>
  );
  return delivered.kind === "automation" && delivered.schedule ? (
    <HintTooltip label={delivered.schedule}>{row}</HintTooltip>
  ) : (
    row
  );
}

function WorkingTimer({ startedAt }: { startedAt: number }) {
  const now = useNow(1_000);
  return <>{formatDuration(now - startedAt)}</>;
}

export function WorkingRow({
  startedAt,
  compacting,
  waiting,
}: {
  startedAt?: number;
  compacting: boolean;
  waiting?: string;
}) {
  const verb = compacting ? "Compacting" : "Working";
  return (
    <div className="border-b border-border/40 pb-2 pt-1">
      <div className="flex h-6 min-w-0 items-baseline gap-2 px-1 text-sm leading-relaxed text-muted-foreground tabular-nums">
        <span
          className={cn(
            "relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap",
            compacting && "text-shimmer",
          )}
        >
          {compacting ? <Minimize2Icon aria-hidden className="size-3 shrink-0" /> : null}
          {waiting ? (
            waiting
          ) : startedAt ? (
            <span>
              {verb} for <WorkingTimer startedAt={startedAt} />
            </span>
          ) : (
            `${verb}…`
          )}
        </span>
      </div>
    </div>
  );
}

export function DetachedRow({ providerName }: { providerName: string }) {
  return (
    <div className="border-b border-border/40 pb-2 pt-1">
      <div className="flex h-6 min-w-0 items-baseline px-1 text-sm leading-relaxed text-muted-foreground">
        Lost {providerName} mid-reply. The rest shows here once it's back.
      </div>
    </div>
  );
}

export function SilentRow() {
  return <p className="px-1 py-2 text-sm text-muted-foreground">{NO_REPLY}</p>;
}

/** The end of the run in flight while no step runs. */
export function ThinkingRow() {
  return (
    <div className="flex min-w-0 items-center gap-1.5 px-0.5 pb-1 pt-0.5">
      <span className="flex size-6 shrink-0 items-center justify-center text-icon-muted">
        <BrainIcon className="block size-4 shrink-0 stroke-2" aria-hidden />
      </span>
      <span className="text-sm leading-relaxed text-secondary-label text-shimmer">Thinking</span>
    </div>
  );
}

export function WorkFoldRow({
  label,
  at,
  expanded,
  onToggle,
}: {
  label: ReactNode;
  at?: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const Icon = expanded ? ChevronDownIcon : ChevronRightIcon;
  return (
    <div className="group relative flex items-center gap-1 border-b border-border/40 pb-2 pe-0.5 pt-1">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="flex cursor-pointer select-none items-center gap-1 rounded-md px-1 text-sm leading-relaxed text-muted-foreground tabular-nums hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring/70"
      >
        <span>{label}</span>
        <Icon className="size-3.5 opacity-70" />
      </button>
      <span className="ms-auto">
        <MessageTime at={at} />
      </span>
    </div>
  );
}

export function ErrorRow({
  message,
  providerName,
  onRetry,
}: {
  message: string;
  providerName: string;
  onRetry?: () => void;
}) {
  return (
    <div className="flex flex-col px-0.5 py-1">
      <div className="flex items-center gap-1.5">
        <span className="flex size-6 shrink-0 items-center justify-center text-destructive">
          <CircleAlertIcon className="size-4 stroke-2" aria-hidden />
        </span>
        <span className="text-sm font-medium leading-relaxed text-destructive">
          {providerName} error
        </span>
      </div>
      <p className="ms-7 select-text text-sm leading-relaxed text-foreground/80">{message}</p>
      {onRetry ? (
        <div className="ms-7 pb-1 pt-1.5">
          <Button type="button" size="xs" variant="outline" onClick={onRetry}>
            <RotateCcwIcon aria-hidden />
            Retry
          </Button>
        </div>
      ) : null}
    </div>
  );
}

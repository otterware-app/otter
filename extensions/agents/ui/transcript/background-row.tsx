/**
 * Adapted from T3 Code (github.com/pingdotgg/t3code, apps/web/src/components/chat/ThreadNow.tsx
 * and BackgroundWorkDetails.tsx; MIT, see THIRD_PARTY_NOTICES.md).
 */
import { useId, useLayoutEffect, useRef, useState } from "react";
import { TerminalIcon } from "lucide-react";
import { Button } from "@otter/ui/components/button";
import { cn } from "@otter/ui/lib/utils";
import {
  type BackgroundPresentation,
  presentBackgroundWork,
} from "../../client/background-work.ts";
import type { BackgroundWork } from "../../client/api.ts";
import { formatDuration } from "../../client/chat-runs.ts";
import { useNow } from "../../client/chat-shelves.ts";

function Elapsed({ since }: { since: number }) {
  const now = useNow(1_000);
  return <span className="tabular-nums">{formatDuration(now - since)}</span>;
}

/** What the agent left running, at the end of the chat: one line, and each command under it. */
export function BackgroundRow({ work }: { work: BackgroundWork }) {
  const { title, description, startedAt, items, waiting } = presentBackgroundWork(work);
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const textRef = useRef<HTMLSpanElement>(null);
  const [cutOff, setCutOff] = useState(false);
  // After each render: new words can overflow without a resize.
  useLayoutEffect(() => {
    const text = textRef.current;
    if (!text) return;
    const measure = () => setCutOff(text.scrollWidth > text.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    return () => observer.disconnect();
  });
  // One command's details only repeat the line, unless it's cut off.
  const expands = open || cutOff || items.length > 1;
  return (
    <div className="text-xs text-muted-foreground">
      <div className={cn("flex min-w-0 items-baseline gap-1.5 px-1", open ? "pb-0.5" : "pb-2")}>
        <TerminalIcon aria-hidden className="size-3.5 shrink-0 self-center" />
        <span ref={textRef} dir="auto" className="min-w-0 truncate">
          {title}
          {description ? (
            <>
              {" "}
              <span className="ms-0.5 text-muted-foreground/70">{description}</span>
            </>
          ) : null}
        </span>
        <span className="ms-1.5 flex shrink-0 items-baseline gap-2.5">
          {startedAt === undefined ? null : <Elapsed since={startedAt} />}
          {expands ? (
            <Button
              variant="link"
              className="h-auto px-0 text-xs text-foreground"
              aria-expanded={open}
              aria-controls={panelId}
              onClick={() => setOpen(!open)}
            >
              {open ? "Hide" : "Details"}
            </Button>
          ) : null}
        </span>
      </div>
      {open ? <Commands id={panelId} items={items} waiting={waiting} /> : null}
    </div>
  );
}

function Commands({
  id,
  items,
  waiting,
}: { id: string } & Pick<BackgroundPresentation, "items" | "waiting">) {
  return (
    <ul id={id} aria-label="Background work" className="mb-1.5 max-h-96 overflow-y-auto pe-0.5">
      {items.map((item, index) => (
        <li key={item.id} className="relative ps-6">
          <span
            aria-hidden
            className="pointer-events-none absolute start-2.5 -top-px bottom-0 w-3 opacity-45"
          >
            {index === items.length - 1 ? null : (
              <span className="absolute inset-y-0 start-0 border-s border-current" />
            )}
            <span className="absolute start-0 top-0 h-[calc(50%+1px)] w-full rounded-es-md border-s border-b border-current" />
          </span>
          <div className="flex items-baseline gap-2 px-1.5 py-0.5">
            <span className="font-medium wrap-anywhere">{item.label}</span>
            <span className="ms-auto shrink-0">
              {item.startedAt === undefined ? (
                waiting ? (
                  "Waiting"
                ) : (
                  "Running"
                )
              ) : (
                <Elapsed since={item.startedAt} />
              )}
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

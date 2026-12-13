import { useLayoutEffect, useRef, type RefObject } from "react";
import { AgentIcon } from "@otter/otter-web/extension-kit/shell/agent-icon";

import { isBlank, useChats } from "../client/chat-store.ts";
import { useChatStatus, type ChatStatus } from "../client/chat-list.ts";
import { ShortcutText } from "@otter/otter-web/extension-kit/keybindings/store";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { useThemeDesign } from "@otter/otter-web/extension-kit/theme/apply-theme";

const STATUS_DOT: Record<ChatStatus, string> = {
  approval: "bg-warning-foreground",
  input: "bg-question-foreground",
  working: "animate-pulse bg-info-foreground",
  failed: "bg-destructive-foreground",
  done: "bg-success-foreground",
};

export function StatusDot({
  status,
  className,
}: {
  status: ChatStatus | null;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        status ? STATUS_DOT[status] : "bg-muted-foreground/70",
        className,
      )}
    />
  );
}

/** The frame's gap round the cards. */
const GAP = 4;

let radius: { design: string; px: number } | null = null;

/** The cards' corner radius (rounded-xl): Otter's 12, or what the theme's design sets. */
function cardRadius(design: string | null): number {
  if (!design) return 12;
  if (radius?.design !== design) {
    const probe = document.createElement("div");
    probe.style.borderTopLeftRadius = "var(--radius-xl)";
    document.body.append(probe);
    radius = { design, px: Number.parseFloat(getComputedStyle(probe).borderTopLeftRadius) || 0 };
    probe.remove();
  }
  return radius.px;
}

function notchShape(width: number, height: number, design: string | null) {
  const R = cardRadius(design);
  const w = width + 2 * GAP + R;
  const h = height + 2 * GAP + R;
  const bottom = h - GAP - 0.5;
  const right = w - GAP - 0.5;
  const edge = [
    `M 0 ${bottom}`,
    `A ${R} ${R} 0 0 0 ${R} ${bottom - R}`,
    `L ${R} ${2 * R}`,
    `A ${R} ${R} 0 0 1 ${2 * R} ${R}`,
    `L ${right - R} ${R}`,
    `A ${R} ${R} 0 0 0 ${right} 0`,
  ].join(" ");
  return { w, h, edge, fill: `${edge} L ${w} 0 L ${w} ${h} L 0 ${h} Z` };
}

/** How far it reaches above the cards' bottom edge, for the panes' `pb-agent-corner`. */
function setClearance(svg: SVGSVGElement, height: number) {
  svg.parentElement?.style.setProperty("--agent-corner-clearance", `${height + GAP}px`);
}

/**
 * A notch cut from the cards' bottom-right corner, round what sits there (`right-1 bottom-1`,
 * `width` by `height`): the agent's button, or its window in the button's place. Without a
 * size, `drawNotch` sizes it. Over the Mac's glass it isn't drawn, and only keeps the panes'
 * clearance.
 */
export function Notch({
  width,
  height,
  ref,
}: {
  width?: number;
  height?: number;
  ref?: RefObject<SVGSVGElement | null>;
}) {
  const design = useThemeDesign() ?? null;
  const shape = width != null && height != null ? notchShape(width, height, design) : null;
  const svgRef = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    if (height != null) setClearance(svg, height);
    const frame = svg.parentElement;
    return () => {
      frame?.style.removeProperty("--agent-corner-clearance");
    };
  }, [height]);
  return (
    <svg
      ref={(el) => {
        svgRef.current = el;
        if (ref) ref.current = el;
      }}
      aria-hidden
      width={shape?.w ?? 0}
      height={shape?.h ?? 0}
      // Over the Mac's glass a cut in the card can't show the glass: what sits there floats.
      className="pointer-events-none absolute right-0 bottom-0 z-40 overflow-visible in-data-window-glass:invisible"
    >
      <path d={shape?.fill} className="fill-sidebar-surface" />
      <path
        d={shape?.edge}
        className="fill-none stroke-(--panel-edge) [stroke-width:1] dark:[stroke-width:0.5]"
      />
    </svg>
  );
}

export function drawNotch(
  svg: SVGSVGElement,
  width: number,
  height: number,
  design: string | null,
) {
  const { w, h, edge, fill } = notchShape(width, height, design);
  setClearance(svg, height);
  svg.setAttribute("width", String(w));
  svg.setAttribute("height", String(h));
  const [fillPath, edgePath] = svg.children;
  fillPath.setAttribute("d", fill);
  edgePath.setAttribute("d", edge);
}

export const BUTTON = 36;

/** The agent's button, in the corner's notch. */
export function AgentCorner({ onOpen }: { onOpen: () => void }) {
  // A settled or snoozed one is behind it: opening starts a new chat (home-view's `openChat`).
  const thread = useChats((s) => {
    const active = s.conversations.find((c) => c.id === s.activeId);
    const shelved = active && (active.settledAt != null || (active.snoozedUntil ?? 0) > Date.now());
    return active && !isBlank(active) && !shelved ? active : null;
  });
  const status = useChatStatus(thread?.id ?? "");
  return (
    <>
      <Notch width={BUTTON} height={BUTTON} />
      <HintTooltip label="Agent" hint={<ShortcutText command="agent.toggle" />} side="top">
        <button
          type="button"
          aria-label="Agent"
          data-tour="chats"
          onClick={onOpen}
          style={{ width: BUTTON, height: BUTTON }}
          className="absolute right-1 bottom-1 z-40 flex cursor-pointer items-center justify-center rounded-lg text-muted-foreground outline-none not-in-data-window-glass:hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus-ring in-data-window-glass:surface-glass in-data-window-glass:right-3 in-data-window-glass:bottom-3 in-data-window-glass:rounded-pill"
        >
          <AgentIcon className="size-4" />
          {thread ? (
            <StatusDot
              status={status}
              className="absolute top-1.5 right-1.5 ring-2 ring-sidebar-surface in-data-window-glass:ring-popover"
            />
          ) : null}
        </button>
      </HintTooltip>
    </>
  );
}

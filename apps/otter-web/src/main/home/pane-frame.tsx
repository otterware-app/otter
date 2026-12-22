import type { ReactNode } from "react";
import { cn } from "@otter/ui/lib/utils";
import type { FullView } from "@otter/extension-browser/ui/browser-tab-strip";
import { usePanelPresence } from "../panel-animations";
import { PaneResizer } from "./panes";
import type { HomePanels } from "./use-panels";

const PANE = "min-h-0 overflow-hidden";
const CARD = `${PANE} workspace-pane relative pr-(--workspace-frame-gap) before:pointer-events-none before:absolute before:left-0 before:right-(--workspace-frame-gap) before:bottom-0 before:top-(--workspace-card-top) before:-z-10 before:rounded-xl after:pointer-events-none after:absolute after:left-0 after:right-(--workspace-frame-gap) after:bottom-0 after:top-(--workspace-card-top) after:z-30 after:rounded-xl after:border after:border-(--panel-edge) dark:after:border-[0.5px]`;
const PANE_SIDEBAR = `${PANE} relative text-sidebar-foreground`;
const PANE_CARD = `${CARD} before:bg-canvas`;
const PANE_FRAME =
  "flex min-h-0 shrink-0 overflow-hidden [[data-panel-animations=true]_&]:transition-[width] [[data-window-resizing]_&]:transition-none! [[data-panel-animations=true]_&]:[transition-duration:var(--panel-animation-duration)] [[data-panel-animations=true]_&]:ease-out";

const JOINED_LIST = "pr-0 before:right-0 after:right-0 before:rounded-r-none after:rounded-r-none";
const JOINED_MAIN =
  "before:rounded-l-none after:rounded-l-none after:border-l-0 dark:after:border-l-0";

type Pane = HomePanels["panes"]["sidebar"];

export function PaneFrame({
  kind,
  pane,
  visible,
  full = false,
  hidden = false,
  children,
}: {
  kind: "sidebar" | "browser" | "panel";
  pane: Pane;
  visible: boolean;
  full?: boolean;
  hidden?: boolean;
  children: ReactNode;
}) {
  const sidebar = kind === "sidebar";
  const { frameRef, paneRef, width } = pane;
  return (
    <div
      ref={frameRef}
      inert={!visible || hidden}
      data-keyboard-pane={sidebar ? undefined : kind}
      data-page-clip={kind === "browser" ? "" : undefined}
      style={{ width: full ? undefined : visible ? width : 0 }}
      className={cn(
        PANE_FRAME,
        sidebar && "-mb-(--workspace-frame-gap)",
        kind === "panel" && "justify-end",
        full && "ml-(--workspace-frame-gap) min-w-0 flex-1",
        hidden && "hidden",
        visible && "[[data-panel-animations=true]_&]:starting:w-0!",
        !visible && "pointer-events-none",
      )}
    >
      <div
        ref={paneRef}
        style={{ width: full ? "100%" : width }}
        data-app-sidebar={sidebar ? "" : undefined}
        className={cn(
          sidebar ? `${PANE_SIDEBAR} drag-region flex flex-col` : PANE_CARD,
          kind === "browser" && (full ? "before:top-0 after:top-0" : JOINED_MAIN),
          kind === "panel" && "pt-(--workspace-card-top) before:bg-card",
          "shrink-0",
        )}
      >
        {kind === "panel" ? (
          <div
            aria-hidden
            className="drag-region absolute inset-x-0 top-0 h-(--workspace-card-top)"
          />
        ) : null}
        {children}
      </div>
    </div>
  );
}

export function CompanionPane({
  kind,
  visible,
  pane,
  animation,
  full,
  children,
}: {
  kind: "browser" | "panel";
  visible: boolean;
  pane: HomePanels["panes"]["browser"];
  animation: HomePanels["animation"];
  full?: FullView | null;
  children: ReactNode;
}) {
  const present = usePanelPresence(visible, animation.active, animation.durationMs);
  if (!present) return null;
  return (
    <>
      {visible && !full ? (
        <PaneResizer key={pane.name} pane={pane} joined={kind === "browser"} />
      ) : null}
      <PaneFrame kind={kind} pane={pane} visible={visible} full={!!full} hidden={full?.homeShown}>
        {children}
      </PaneFrame>
    </>
  );
}

export function MailFrame({
  pane,
  layout,
  fullInbox,
  split = false,
  list,
  children,
}: {
  pane: Pane;
  layout: HomePanels["content"];
  fullInbox: boolean;
  split?: boolean;
  list: ReactNode;
  children: ReactNode;
}) {
  const { paneRef: listPaneRef, width: listWidth } = pane;
  const { listMounted, listVisible, joined, showMain } = layout;
  return (
    <div data-main-pane="" className="relative flex min-h-0 min-w-0 flex-1">
      {listMounted ? (
        <>
          {/* Full inbox keeps the list mounted for scroll position, selection and next-message shortcuts. */}
          <div
            ref={listPaneRef}
            style={{ width: fullInbox ? undefined : listWidth }}
            className={cn(
              fullInbox
                ? `${PANE_CARD} min-w-0 flex-1`
                : `${PANE_CARD} sidebar-slide shrink-0 [transition-property:width]`,
              (joined || split) && JOINED_LIST,
              !listVisible && "invisible absolute inset-0",
            )}
            inert={!listVisible}
            data-tour="list"
          >
            {list}
          </div>
          {joined ? <PaneResizer pane={pane} joined /> : null}
        </>
      ) : null}
      <div
        className={cn(
          `${PANE_CARD} min-w-0 flex-1 flex-col`,
          joined && JOINED_MAIN,
          split && JOINED_LIST,
          showMain ? "flex" : "hidden",
        )}
        inert={!showMain}
        data-tour={showMain ? "reader" : undefined}
      >
        {children}
      </div>
    </div>
  );
}

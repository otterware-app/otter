import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ChatTabRef } from "@otter/contracts/chats";
import {
  chatChangeTab,
  chatFileKey,
  fileTabTitle,
  useChatTabMessage,
} from "../client/chat-files.ts";
import { features } from "@otter/otter-web/extension-kit/features";
import { useCommandHandlers } from "@otter/otter-web/extension-kit/keybindings/dispatch";
import { useLatest } from "@otter/client/use-latest";
import { useMailChatContext } from "../client/chat-context.ts";
import { isBlank, newChat, openChatTab, useChats, watchChat } from "../client/chat-store.ts";
import { AgentBrowser } from "./browser/agent-browser";
import { ChatContextButton, ChatDetailsDock } from "./chat-context-panel";
import { readDetailsDocked, saveDetailsDocked } from "../client/chat-details.ts";
import { DomFind } from "@otter/otter-web/extension-kit/shell/find";
import { ChatTitle } from "./chat-title";
import { ChatView } from "./chat-view";
import {
  usePanelAnimationSettings,
  usePanelPresence,
} from "@otter/otter-web/extension-kit/panel-animations";
import { cn } from "@otter/ui/lib/utils";
import type { ChatChange } from "../client/api.ts";
import { useChatWidth } from "./workspace/use-chat-width";
import { useWorkspaceTabs } from "./workspace/use-workspace-tabs";
import { TabContent } from "./workspace/tab-content";
import { TabStrip } from "./workspace/tab-strip";

export type ChatPanelControl = { toggle: () => void; newPage: () => void };

/** Wide enough for the details to sit beside the chat's messages (max-w-3xl, centred) without covering them. */
const DOCK_WIDTH = 768 + 2 * (320 + 24);

const SLIDING =
  "transition-[flex-grow,min-width] [transition-duration:var(--panel-animation-duration)] ease-out";

function useWideEnough(ref: RefObject<HTMLElement | null>, min: number): boolean {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= min));
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, min]);
  return wide;
}

function useReplaceMissingChat(
  chatId: string,
  exists: boolean,
  agentForNewChat: string,
  onSelectChat: (chatId: string) => void,
) {
  const missing = useChats((s) => s.ready) && !exists;
  const onSelectChatRef = useLatest(onSelectChat);
  useEffect(() => {
    if (!missing) return;
    const { activeId, conversations } = useChats.getState();
    const canShowActive = activeId !== chatId && conversations.some((c) => c.id === activeId);
    onSelectChatRef.current(canShowActive ? activeId : newChat(agentForNewChat));
  }, [missing, chatId, agentForNewChat, onSelectChatRef]);
}

function useFindInChat(
  chatKey: string,
  enabled: boolean,
  columnRef: RefObject<HTMLDivElement | null>,
) {
  const transcriptRef = useRef<HTMLElement | null>(null);
  const [find, setFind] = useState<{ chatKey: string; focusKey: number } | null>(null);
  if (find && find.chatKey !== chatKey) setFind(null);
  useCommandHandlers({
    "agents.find": () => {
      if (!enabled) return false;
      transcriptRef.current = columnRef.current?.querySelector<HTMLElement>('[role="log"]') ?? null;
      setFind((previous) => ({ chatKey, focusKey: (previous?.focusKey ?? 0) + 1 }));
    },
  });
  return find ? (
    <DomFind
      root={transcriptRef}
      label="Find in chat"
      focusKey={find.focusKey}
      onClose={() => {
        setFind(null);
        columnRef.current?.focus();
      }}
    />
  ) : null;
}

function useMailContext(shown: ChatTabRef | undefined, messageId: string | null | undefined) {
  const showsMail = messageId && (shown?.kind === "thread" || shown?.kind === "draft");
  return useMailChatContext({
    accountId: showsMail ? shown.accountId : null,
    messageId: showsMail ? messageId : null,
  });
}

function useDetailsDock(columnRef: RefObject<HTMLElement | null>, hasDetails: boolean) {
  const roomy = useWideEnough(columnRef, DOCK_WIDTH);
  const [shown, setShown] = useState(readDetailsDocked);
  const toggle = () => {
    saveDetailsDocked(!shown);
    setShown(!shown);
  };
  return { docked: roomy && hasDetails, shown, toggle };
}

function columnClass(panelPresent: boolean, panelOpen: boolean, animated: boolean) {
  if (!panelPresent) return "min-w-0 flex-1";
  return cn("shrink", animated && SLIDING, panelOpen ? "min-w-[300px] grow-0" : "min-w-0 grow");
}

export function ChatWorkspace({
  chatId,
  titleLeading,
  titleTrailing,
  inputRef,
  closeTabRef,
  panelRef,
  onPanelOpen,
  onNavigate,
  onSelectChat,
  onOpenTask,
}: {
  closeTabRef: MutableRefObject<(() => boolean) | null>;
  panelRef: MutableRefObject<ChatPanelControl | null>;
  onPanelOpen: (open: boolean) => void;
  chatId: string;
  titleLeading?: ReactNode;
  titleTrailing?: ReactNode;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onNavigate: (change: ChatChange) => Promise<void>;
  onSelectChat: (chatId: string) => void;
  onOpenTask: (key: string) => void;
}) {
  const convo = useChats((s) => s.conversations.find((c) => c.id === chatId));
  const ownerId = useChats((state) => state.owner?.id);
  const chatKey = JSON.stringify([ownerId, chatId]);
  const blank = !convo || isBlank(convo);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement | null>(null);

  const { tabs, shown, live, panelOpen, newPage, close, openDetail, selectedAgent } =
    useWorkspaceTabs({
      chatId,
      convo,
      workspaceRef,
      closeTabRef,
      panelRef,
      onPanelOpen,
    });
  const message = useChatTabMessage(shown?.ref, chatId);
  const context = useMailContext(shown?.ref, message.data);
  useEffect(() => {
    watchChat(chatId);
    return () => watchChat(null);
  }, [chatId]);
  useReplaceMissingChat(chatId, convo !== undefined, selectedAgent, onSelectChat);

  const open = useCallback(
    (ref: ChatTabRef, title: string) => openChatTab(chatId, ref, title),
    [chatId],
  );
  const queryClient = useQueryClient();
  const provider = convo?.provider;
  const sessionId = convo?.sessionId;
  const openFreshFile = useCallback(
    (href: string) => {
      open({ kind: "file", href }, fileTabTitle(href));
      void queryClient.invalidateQueries({ queryKey: chatFileKey(provider, sessionId, href) });
    },
    [open, queryClient, provider, sessionId],
  );
  const openChange = async (change: ChatChange) => {
    const tab = chatChangeTab(change, features.browser);
    if (tab) open(tab.ref, tab.title);
    else await onNavigate(change);
  };

  const { width, start } = useChatWidth();
  const { active: animated, durationMs } = usePanelAnimationSettings(`chat:${chatId}`);
  const panelPresent = usePanelPresence(panelOpen, animated, durationMs);

  const dock = useDetailsDock(columnRef, !blank);
  const details =
    dock.docked && dock.shown && convo ? (
      <ChatDetailsDock
        convo={convo}
        onOpen={openDetail}
        onOpenTask={onOpenTask}
        onShowChat={onSelectChat}
      />
    ) : null;
  const findBar = useFindInChat(chatKey, !blank, columnRef);

  return (
    <div ref={workspaceRef} className="relative flex min-h-0 min-w-0 flex-1" data-tour="workspace">
      <div
        ref={columnRef}
        tabIndex={-1}
        style={panelPresent ? { flexBasis: width } : undefined}
        className={cn(
          "relative flex min-h-0 flex-col outline-none",
          columnClass(panelPresent, panelOpen, animated),
        )}
      >
        <ChatView
          key={chatKey}
          chatId={chatId}
          context={context}
          centered={blank}
          inputRef={inputRef}
          onOpenChange={openChange}
          onOpenFile={openFreshFile}
          onShowChat={onSelectChat}
        />
        {/* data-toolbar: the window's own drag strip steps back, so it can't swallow the tabs' clicks.
            A new chat has no title of its own: its bar floats over the empty chat. After the
            transcript in the page (first on screen): Electron's drag regions go in page order,
            and the transcript's, scrolled up under the bar, would otherwise cut it out. */}
        <div
          ref={barRef}
          data-toolbar=""
          className={cn(
            "drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-workspace px-4",
            blank ? "absolute inset-x-0 top-0 z-10" : "relative order-first",
          )}
        >
          {titleLeading}
          {blank ? (
            <span className="flex-1" />
          ) : (
            <>
              <ChatTitle
                chat={convo}
                className="text-sm font-medium text-foreground font-reading"
              />
              <span className="flex-1" />
              <ChatContextButton
                convo={convo}
                onOpenTask={onOpenTask}
                onShowChat={onSelectChat}
                onOpen={openDetail}
                docked={dock.docked}
                anchor={barRef}
                shown={dock.shown}
                onToggle={dock.toggle}
              />
            </>
          )}
          {panelOpen ? null : titleTrailing}
        </div>
        {findBar || details ? (
          <div className="pointer-events-none absolute top-[calc(var(--workspace-topbar-height)+0.75rem)] right-3 bottom-4 z-20 flex w-80 flex-col gap-workspace *:pointer-events-auto">
            {findBar}
            {details}
          </div>
        ) : null}
      </div>
      {panelPresent ? (
        <SidePanel
          open={panelOpen}
          animated={animated}
          onResizeStart={start}
          tabStrip={
            <TabStrip
              key={chatKey}
              chatId={chatId}
              tabs={tabs}
              shownId={shown?.id}
              live={live}
              onClose={close}
              newPage={newPage}
            >
              {titleTrailing}
            </TabStrip>
          }
        >
          {live?.shown && convo ? (
            <AgentBrowser
              key={JSON.stringify([ownerId, chatId, convo.provider, live.sessionId])}
              provider={convo.provider}
              sessionId={live.sessionId}
              agentName={live.agentName}
              activity={live.activity}
              browsing={live.browsing}
              onPage={live.onPage}
            />
          ) : null}
          {shown ? (
            <TabContent
              key={JSON.stringify([ownerId, chatId, shown.id])}
              chatId={chatId}
              tab={shown}
              message={message}
              onClose={() => close(shown)}
              onCited={() => inputRef.current?.focus()}
            />
          ) : null}
        </SidePanel>
      ) : null}
    </div>
  );
}

function SidePanel({
  open,
  animated,
  onResizeStart,
  tabStrip,
  children: page,
}: {
  open: boolean;
  animated: boolean;
  onResizeStart: ReturnType<typeof useChatWidth>["start"];
  tabStrip: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <div className={cn("relative z-20 w-0 shrink-0", !open && "hidden")} aria-hidden>
        <div
          onPointerDown={onResizeStart}
          className="no-drag group absolute inset-y-0 -left-[3px] flex w-1.5 cursor-col-resize justify-center"
        >
          <div className="w-px bg-border/70 group-hover:bg-input" />
        </div>
      </div>
      <div
        className={cn(
          "flex min-h-0 basis-0 flex-col overflow-hidden",
          animated && SLIDING,
          open
            ? cn("min-w-[360px] grow", animated && "starting:min-w-0 starting:grow-0")
            : "pointer-events-none min-w-0 grow-0",
        )}
      >
        <div className="relative flex min-h-0 flex-1 flex-col">{page}</div>
        {tabStrip}
      </div>
    </>
  );
}

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
  type KeyboardEvent,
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
import { matchesCommand } from "@otter/otter-web/extension-kit/keybindings/dispatch";
import { useLatest } from "@otter/client/use-latest";
import { useMailChatContext } from "../client/chat-context.ts";
import { isBlank, newChat, openChatTab, useChats, watchChat } from "../client/chat-store.ts";
import { AgentBrowser } from "./browser/agent-browser";
import { ChatContextButton, ChatDetailsDock } from "./chat-context-panel";
import { readDetailsDocked, saveDetailsDocked } from "../client/chat-details.ts";
import { DomFind } from "@otter/otter-web/extension-kit/shell/find";
import { ChatTitle } from "./chat-title";
import { ChatView } from "./chat-view";
import { AgentAvatar } from "./agent-providers";
import {
  usePanelAnimationSettings,
  usePanelPresence,
} from "@otter/otter-web/extension-kit/panel-animations";
import { cn } from "@otter/ui/lib/utils";
import type { ChatChange } from "../client/api.ts";
import { openClawAgentId } from "../client/agent-providers.ts";
import { useChatWidth } from "./workspace/use-chat-width";
import { useWorkspaceTabs } from "./workspace/use-workspace-tabs";
import { TabContent } from "./workspace/tab-content";
import { TabStrip } from "./workspace/tab-strip";

export type ChatPanelControl = { toggle: () => void; newPage: () => void };

/** Wide enough for the details to sit beside the chat's messages (max-w-3xl, centred) without covering them. */
const DOCK_WIDTH = 768 + 2 * (320 + 24);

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
  const workspaceRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);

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
  const mail = shown?.ref.kind === "thread" || shown?.ref.kind === "draft" ? shown.ref : null;
  const context = useMailChatContext({
    accountId: mail && message.data ? mail.accountId : null,
    messageId: mail ? (message.data ?? null) : null,
  });
  const { width, start } = useChatWidth();

  useEffect(() => {
    watchChat(chatId);
    return () => watchChat(null);
  }, [chatId]);

  // A chat this device doesn't have (deleted, or a new one's address after a restart): the
  // chat showing instead, or a new one.
  const ready = useChats((s) => s.ready);
  const missing = ready && !convo;
  const onSelectChatRef = useLatest(onSelectChat);
  useEffect(() => {
    if (!missing) return;
    const { activeId, conversations } = useChats.getState();
    const there = activeId !== chatId && conversations.some((c) => c.id === activeId);
    onSelectChatRef.current(there ? activeId : newChat(selectedAgent));
  }, [missing, chatId, selectedAgent, onSelectChatRef]);

  const open = useCallback(
    (ref: ChatTabRef, title: string) => openChatTab(chatId, ref, title),
    [chatId],
  );
  const queryClient = useQueryClient();
  const convoProvider = convo?.provider;
  const convoSessionId = convo?.sessionId;
  // The agent may have rewritten the file since its tab first loaded it.
  const openFile = useCallback(
    (href: string) => {
      open({ kind: "file", href }, fileTabTitle(href));
      void queryClient.invalidateQueries({
        queryKey: chatFileKey(convoProvider, convoSessionId, href),
      });
    },
    [open, queryClient, convoProvider, convoSessionId],
  );
  const openChange = async (change: ChatChange) => {
    const tab = chatChangeTab(change, features.browser);
    if (tab) open(tab.ref, tab.title);
    else await onNavigate(change);
  };
  const { active: animated, durationMs } = usePanelAnimationSettings(`chat:${chatId}`);
  const panelPresent = usePanelPresence(panelOpen, animated, durationMs);
  // The chat and its panel trade the room: one's grow rises as the other's falls, so they always fill it.
  const sliding =
    animated &&
    "transition-[flex-grow,min-width] [transition-duration:var(--panel-animation-duration)] ease-out";
  const blank = !convo || isBlank(convo);
  const roomy = useWideEnough(columnRef, DOCK_WIDTH);
  const [detailsShown, setDetailsShown] = useState(readDetailsDocked);
  const docked = roomy && !blank;
  const transcriptRef = useRef<HTMLElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const [find, setFind] = useState<{ chatKey: string; focusKey: number } | null>(null);
  if (find && find.chatKey !== chatKey) setFind(null);
  // ⌘F in the chat finds in it; elsewhere it's the app's search.
  const findInChat = (event: KeyboardEvent<HTMLDivElement>) => {
    if (blank || !matchesCommand(event.nativeEvent, "search.focus")) return;
    event.preventDefault();
    transcriptRef.current = columnRef.current?.querySelector<HTMLElement>('[role="log"]') ?? null;
    setFind((previous) => ({ chatKey, focusKey: (previous?.focusKey ?? 0) + 1 }));
  };
  const chat = (
    <ChatView
      key={chatKey}
      chatId={chatId}
      context={context}
      centered={blank}
      inputRef={inputRef}
      onOpenChange={openChange}
      onOpenFile={openFile}
      onShowChat={onSelectChat}
    />
  );

  return (
    <div ref={workspaceRef} className="relative flex min-h-0 min-w-0 flex-1" data-tour="workspace">
      <div
        ref={columnRef}
        tabIndex={-1}
        onKeyDown={findInChat}
        style={panelPresent ? { flexBasis: width } : undefined}
        className={cn(
          "relative flex min-h-0 flex-col outline-none",
          panelPresent
            ? cn("shrink", sliding, panelOpen ? "min-w-[300px] grow-0" : "min-w-0 grow")
            : "min-w-0 flex-1",
        )}
      >
        {chat}
        {/* data-toolbar: the window's own drag strip steps back, so it can't swallow the tabs' clicks.
            A new chat has no title of its own: its bar floats over the empty chat. After the
            transcript in the page (first on screen): Electron's drag regions go in page order,
            and the transcript's, scrolled up under the bar, would otherwise cut it out. */}
        <div
          ref={barRef}
          data-toolbar=""
          className={cn(
            "drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-2 px-4",
            blank ? "absolute inset-x-0 top-0 z-10" : "relative order-first",
          )}
        >
          {titleLeading}
          {blank ? (
            <span className="flex-1" />
          ) : (
            <>
              <AgentAvatar id={convo.provider} agent={openClawAgentId(convo.sessionId)} />
              <ChatTitle
                chat={convo}
                className="text-sm font-medium text-foreground font-reading"
              />
              <span className="flex-1" />
              <ChatContextButton
                convo={convo}
                onOpenTask={onOpenTask}
                onOpen={openDetail}
                docked={docked}
                anchor={barRef}
                shown={detailsShown}
                onToggle={() => {
                  saveDetailsDocked(!detailsShown);
                  setDetailsShown(!detailsShown);
                }}
              />
            </>
          )}
          {panelOpen ? null : titleTrailing}
        </div>
        {find !== null || (docked && detailsShown && convo) ? (
          <div className="pointer-events-none absolute top-[calc(var(--workspace-topbar-height)+0.75rem)] right-3 bottom-4 z-20 flex w-80 flex-col gap-2 *:pointer-events-auto">
            {find !== null ? (
              <DomFind
                root={transcriptRef}
                label="Find in chat"
                focusKey={find.focusKey}
                onClose={() => {
                  setFind(null);
                  columnRef.current?.focus();
                }}
              />
            ) : null}
            {docked && detailsShown && convo ? (
              <ChatDetailsDock convo={convo} onOpen={openDetail} onOpenTask={onOpenTask} />
            ) : null}
          </div>
        ) : null}
      </div>
      {panelPresent ? (
        <>
          <div className={cn("relative z-20 w-0 shrink-0", !panelOpen && "hidden")} aria-hidden>
            <div
              onPointerDown={start}
              className="no-drag group absolute inset-y-0 -left-[3px] flex w-1.5 cursor-col-resize justify-center"
            >
              <div className="w-px bg-border/70 group-hover:bg-input" />
            </div>
          </div>
          <div
            className={cn(
              "flex min-h-0 basis-0 flex-col overflow-hidden",
              sliding,
              panelOpen
                ? cn("min-w-[360px] grow", animated && "starting:min-w-0 starting:grow-0")
                : "pointer-events-none min-w-0 grow-0",
            )}
          >
            <div className="relative flex min-h-0 flex-1 flex-col">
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
            </div>
            {/* After the tab's page, as the chat's bar is: so it scrolls under the bar without cutting it out. */}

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
          </div>
        </>
      ) : null}
    </div>
  );
}

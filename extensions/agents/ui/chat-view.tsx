import { useCallback, useEffect, useState, type ReactNode, type RefObject } from "react";
import { MessageScroller } from "@shadcn/react/message-scroller";
import { ArrowDownIcon, MailIcon } from "lucide-react";
import { ScrollArea } from "@otter/ui/components/scroll-area";
import { callTurns } from "../client/transcript.ts";
import type { MailChatContext } from "../client/chat-context.ts";
import { CiteSelectionButton, useCitations } from "./chat-cite";
import {
  AttachmentPreview,
  type PreviewFile,
} from "@otter/otter-web/extension-kit/shell/attachment-preview";
import { readChatFile, readChatImage } from "../client/chat-files.ts";
import { canSteer, runAsking } from "../client/composer.ts";
import { DropOverlay, useComposerAttachments, useFileDrop } from "./chat-attachments";
import {
  cancelQueuedEdit,
  editQueued,
  forkChat,
  isElsewhere,
  loadChat,
  removeQueued,
  steerQueued,
  useChats,
  type ChatTurn,
  type Conversation,
  type QueuedMessage,
} from "../client/chat-store.ts";
import { QueuedMessages } from "./chat-queue";
import { agentNameOf, runWaitsOn } from "../client/chat-list.ts";
import { chatBackground } from "../client/background-work.ts";
import { BackgroundRow } from "./transcript/background-row";
import { ChatTranscript } from "./transcript/chat-transcript";
import { ChatComposer } from "./composer/chat-composer";
import { toast } from "@otter/ui/components/toast";
import { Button } from "@otter/ui/components/button";
import { cn } from "@otter/ui/lib/utils";
import { type AgentId, type ChatChange } from "../client/api.ts";
import {
  canRunChat,
  isProviderUsable,
  openClawAgentId,
  useChatProvider,
  type ChatProvider,
} from "../client/agent-providers.ts";
import { appApi } from "@otter/otter-web/extension-kit/app-api";
import { useUpdateAgents } from "../client/agent-settings.ts";
import { ChatSetup, RemovedAgent } from "./chat-setup";

const NO_QUEUE: QueuedMessage[] = [];

function useChatImageLoader(provider?: AgentId, sessionId?: string | null) {
  return useCallback(
    async (href: string) => {
      if (!provider) throw new Error("Open the image from its chat.");
      return readChatImage(provider, sessionId ?? null, href);
    },
    [provider, sessionId],
  );
}

function useChatFilePreview(convo: Conversation | undefined) {
  const [file, setFile] = useState<PreviewFile | null>(null);
  const open = (href: string) => {
    if (!convo) return;
    void readChatFile(convo.provider, convo.sessionId, href)
      .then((read) => setFile({ ...read, load: async () => read.data }))
      .catch((error: unknown) =>
        toast.error(error instanceof Error ? error.message : "Couldn't open the file."),
      );
  };
  return { file, open, close: () => setFile(null) };
}

const toastFailure = (title: string) => (error: unknown) =>
  toast.error(title, { description: error instanceof Error ? error.message : String(error) });

function useShownChat(chatId: string) {
  const convo = useChats((s) => s.conversations.find((c) => c.id === chatId));
  const unloaded = convo !== undefined && !convo.loaded;
  useEffect(() => {
    if (unloaded) void loadChat(chatId);
  }, [unloaded, chatId]);
  const hydrating = useChats((s) => s.hydrating === chatId);
  const turns = callTurns(convo?.turns ?? []);
  const chat = useChatProvider(convo);
  const empty = turns.length === 0;
  const needsSetup = Boolean(chat.state) && !chat.usable && empty;
  const isNew = empty && !hydrating && !unloaded;
  return { convo, turns, chat, hydrating, needsSetup, isNew };
}

export function ChatView({
  chatId,
  context,
  onClearQuote,
  inputRef,
  onOpenChange,
  onOpenFile,
  onShowChat,
  compact = false,
  centered = false,
}: {
  chatId: string;
  context: MailChatContext;
  onClearQuote?: () => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onOpenChange: (change: ChatChange) => Promise<void>;
  onOpenFile?: (href: string) => void;
  onShowChat?: (chatId: string) => void;
  compact?: boolean;
  centered?: boolean;
}) {
  const { convo, turns, chat, hydrating, needsSetup, isNew } = useShownChat(chatId);
  const queue = useChats((s) =>
    s.queue.some((m) => m.convoId === chatId) ? s.queue : NO_QUEUE,
  ).filter((m) => m.convoId === chatId);
  const editingQueued = useChats((s) =>
    s.editingQueued?.convoId === chatId ? s.editingQueued.id : null,
  );
  const canSendQueued = useChats((s) => canSteer(s, chatId));
  const updateSettings = useUpdateAgents();

  const files = useComposerAttachments();
  const drop = useFileDrop((dropped) => {
    void files.add(dropped);
    inputRef.current?.focus();
  });
  const [transcript, setTranscript] = useState<HTMLDivElement | null>(null);
  const citing = useCitations(chatId, () => inputRef.current?.focus());
  const preview = useChatFilePreview(convo);

  const waitsMidColumn = centered && isNew;

  return (
    <div
      className={cn("relative flex min-h-0 flex-1 flex-col", compact && "[--text-sm:0.8125rem]")}
      {...(needsSetup ? {} : drop.handlers)}
    >
      {drop.active ? <DropOverlay /> : null}
      {needsSetup ? (
        <ChatSetup chat={chat} />
      ) : (
        <MessageScroller.Provider autoScroll defaultScrollPosition="end">
          <MessageScroller.Root
            className={cn(
              "relative flex-1",
              waitsMidColumn ? "min-h-(--workspace-topbar-height)" : "min-h-0",
            )}
          >
            <ScrollArea
              className="h-full"
              viewportClassName={
                compact
                  ? "scroll-edges px-1 pb-2 pt-2"
                  : "topbar-scroll-fade px-3 pb-3 pt-(--workspace-titlebar-scroll-fade-height)"
              }
              render={<MessageScroller.Viewport />}
            >
              <MessageScroller.Content
                ref={setTranscript}
                className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-2"
              >
                <Transcript
                  chatId={chatId}
                  convo={convo}
                  turns={turns}
                  loading={hydrating && turns.length === 0}
                  chat={chat}
                  onOpenFile={onOpenFile ?? preview.open}
                  onOpenChange={onOpenChange}
                  onShowChat={onShowChat}
                />
                <QueuedMessages
                  items={queue}
                  editingId={editingQueued}
                  canSend={canSendQueued}
                  onSend={steerQueued}
                  onEdit={(id) => {
                    editQueued(id);
                    inputRef.current?.focus();
                  }}
                  onCancelEdit={() => cancelQueuedEdit(chatId)}
                  onRemove={removeQueued}
                />
              </MessageScroller.Content>
            </ScrollArea>
            <MessageScroller.Button
              direction="end"
              render={(props, state) =>
                state.active ? (
                  <button
                    {...props}
                    type="button"
                    aria-label="Jump to latest"
                    className="surface-glass absolute bottom-3 left-1/2 flex size-8 -translate-x-1/2 items-center justify-center rounded-full text-muted-foreground hover:text-foreground"
                  >
                    <ArrowDownIcon className="size-3.5" />
                  </button>
                ) : null
              }
            />
            <CiteSelectionButton
              root={transcript}
              onCite={(text, range) => citing.cite(text, range)}
            />
            {citing.editor}
            {isNew && !centered && !compact ? (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-4 px-6">
                <MailIcon
                  aria-hidden
                  strokeWidth={1.25}
                  className="size-10 text-muted-foreground"
                />
                <h1 className="w-full max-w-3xl text-balance text-center text-2xl font-normal tracking-tight text-foreground">
                  {context.headline}
                </h1>
              </div>
            ) : null}
          </MessageScroller.Root>
          <ComposerOrNotice convo={convo} started={turns.length > 0} chat={chat}>
            <ChatComposer
              chatId={chatId}
              convo={convo}
              chat={chat}
              context={context}
              onClearQuote={onClearQuote}
              files={files}
              inputRef={inputRef}
              onEditCitation={citing.edit}
              onSent={citing.close}
              updateSettings={updateSettings}
              compact={compact}
              centered={waitsMidColumn}
            />
          </ComposerOrNotice>
          {compact ? null : (
            <div
              key={chatId}
              aria-hidden
              className={cn(
                "transition-[height] duration-500 ease-[cubic-bezier(0.2,0.8,0.2,1)]",
                waitsMidColumn ? "h-[42%]" : "h-0",
              )}
            />
          )}
        </MessageScroller.Provider>
      )}
      <AttachmentPreview file={preview.file} onClose={preview.close} />
    </div>
  );
}

function Transcript({
  chatId,
  convo,
  turns,
  loading,
  chat,
  onOpenFile,
  onOpenChange,
  onShowChat,
}: {
  chatId: string;
  convo: Conversation | undefined;
  turns: ChatTurn[];
  loading: boolean;
  chat: ChatProvider;
  onOpenFile: (href: string) => void;
  onOpenChange: (change: ChatChange) => Promise<void>;
  onShowChat?: (chatId: string) => void;
}) {
  const streaming = useChats((s) => Boolean(s.runs[chatId]));
  const waiting = useChats((s) => convo && runWaitsOn(s, convo));
  const background = useChats((s) => (convo ? chatBackground(s, convo) : null));
  const asking = useChats((s) => runAsking(s, chatId));
  const loadImage = useChatImageLoader(convo?.provider, convo?.sessionId);
  const canFork = chat.provider?.forks && convo?.sessionId;
  const fork = (turnId: string) =>
    forkChat(chatId, turnId).then(
      (forked) => forked && onShowChat?.(forked),
      toastFailure("Couldn't fork this chat"),
    );
  return (
    <>
      {loading ? (
        <div className="px-2 pt-6 text-center text-sm text-placeholder">
          Loading this session from {chat.name}…
        </div>
      ) : null}
      <ChatTranscript
        turns={turns}
        streaming={streaming}
        waiting={waiting}
        asking={asking}
        detached={Boolean(convo?.openRequest)}
        providerName={chat.name}
        source={{ provider: chat.id ?? "", onShowChat }}
        onOpenFile={onOpenFile}
        loadImage={loadImage}
        onOpenContext={({ title, target }) => {
          onOpenChange({ title, action: "updated", target }).catch(
            toastFailure("Couldn't open this item"),
          );
        }}
        onOpenChange={onOpenChange}
        onFork={canFork ? fork : undefined}
      />
      {background ? <BackgroundRow work={background} /> : null}
    </>
  );
}

const isAgentRemoved = ({ id, state, provider }: ChatProvider) =>
  state && !provider && !state.others.some((other) => other.id === id);

const isAgentOff = ({ provider }: ChatProvider, sessionId: string | null) =>
  isProviderUsable(provider) && !canRunChat(provider, sessionId);

function ComposerOrNotice({
  convo,
  started,
  chat,
  children: composer,
}: {
  convo: Conversation | undefined;
  started: boolean;
  chat: ChatProvider;
  children: ReactNode;
}) {
  const device = useChats((s) => s.device);
  if (convo?.device && isElsewhere(convo, device))
    return (
      <p className="shrink-0 px-6 pb-4 pt-2 text-center text-body text-muted-foreground">
        This chat ran in {chat.name} on {convo.device.name}. Continue it there.
      </p>
    );
  if (!convo || !started) return composer;
  if (isAgentRemoved(chat)) return <RemovedAgent convo={convo} chat={chat} />;
  if (!isAgentOff(chat, convo.sessionId)) return composer;
  return (
    <div className="flex shrink-0 flex-col items-center gap-2 px-6 pb-4 pt-2 text-center text-body text-muted-foreground">
      {agentNameOf(chat.state, convo.provider, openClawAgentId(convo.sessionId))} is turned off.
      <Button
        size="sm"
        onClick={() => void appApi.openSettings({ pane: "agents", item: convo.provider })}
      >
        Open Settings
      </Button>
    </div>
  );
}

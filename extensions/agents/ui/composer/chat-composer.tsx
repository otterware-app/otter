import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { agentContribution } from "@otter/otter-web/extension-kit/extensions/registry";
import { PlusIcon, QuoteIcon } from "lucide-react";
import type { MailChatContext } from "../../client/chat-context.ts";
import { removeCitation, type Citation } from "../../client/chat-cite.ts";
import {
  agentPick,
  alternateOf,
  canSteer as canSteerRun,
  composeOutgoing,
  composerHasContent,
  runRequests,
} from "../../client/composer.ts";
import {
  AttachmentChip,
  ComposerAttachments,
  filesFromPaste,
  type useComposerAttachments,
} from "../chat-attachments";
import { useFollowUpBehavior } from "../../client/chat-queue.ts";
import {
  cancelQueuedEdit,
  editQueued as editQueuedMessage,
  sendMessage,
  setCitations,
  setDraft,
  steerQueued,
  stopRun,
  updateQueued,
  useChats,
  type Conversation,
  type Outgoing,
} from "../../client/chat-store.ts";
import { ContextKindIcon, SkillBadge } from "../message-context";
import { TalkBar, TalkButton } from "../talk/chat-talk";
import { useTalk } from "../../client/talk.ts";
import { toast } from "@otter/ui/components/toast";
import { useCommandHandlers } from "@otter/otter-web/extension-kit/keybindings/dispatch";
import { IconButton } from "@otter/ui/components/button";
import { Textarea } from "@otter/ui/components/textarea";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import type { AgentSettingsPatch } from "../../client/api.ts";
import { openClawAgentId, type ChatProvider } from "../../client/agent-providers.ts";
import { composerShortcut } from "./shortcuts";
import { AgentPicker } from "../pickers/agent-picker";
import { AgentControls } from "./agent-controls";
import { SkillPicker, useSkillPicker } from "./skill-picker";
import { SendButton } from "./send-button";
import { PendingRequest } from "./pending-request";
import { pendingCard } from "./pending-card";

const NO_CITATIONS: Citation[] = [];

function useMailAttachment({ quote, attached }: MailChatContext) {
  const [included, setIncluded] = useState(true);
  const [seenQuote, setSeenQuote] = useState(quote);
  if (seenQuote !== quote) {
    setSeenQuote(quote);
    if (quote) setIncluded(true);
  }
  return { mail: attached, included, toggle: () => setIncluded((on) => !on) };
}

function useMessageDraft(props: ChatComposerProps) {
  const { chatId, convo, chat, context, files } = props;
  const agentId = chat.id ?? "";
  const text = useChats((s) => s.drafts[chatId] ?? "");
  const citations = useChats((s) => s.citations[chatId]) ?? NO_CITATIONS;
  const followUp = useFollowUpBehavior();
  const picker = useSkillPicker(chatId, text, agentId, chat.usable, props.inputRef);
  const attachment = useMailAttachment(context);
  const editing = useChats((s) => (s.editingQueued?.convoId === chatId ? s.editingQueued : null));
  useEffect(() => () => cancelQueuedEdit(chatId), [chatId]);

  const hasContent = composerHasContent({
    draft: text,
    skill: picker.activeSkill,
    files: files.count,
    citations: citations.length,
  });

  const takeMessage = (): Outgoing | null => {
    const turnsLoaded = convo?.loaded;
    if (!hasContent || !chat.usable || !turnsLoaded) return null;
    const taken = files.take();
    if (!taken) {
      toast.info("Attachments are still being added");
      return null;
    }
    const attached = attachment.included ? attachment.mail : null;
    setDraft(chatId, "");
    picker.clear();
    setCitations(chatId, () => []);
    props.onSent();
    if (attached && context.quote) props.onClearQuote?.();
    return composeOutgoing({
      convoId: convo.id,
      agentId,
      draft: text,
      skill: picker.activeSkill,
      citations,
      staged: taken.staged,
      sent: taken.sent,
      attached,
      mailReader: agentContribution(chat.provider?.kind ?? "")?.mailReader,
    });
  };

  const saveQueuedEdit = (id: string) => {
    const edited = text.trim();
    if (!edited) return;
    updateQueued(id, edited);
    cancelQueuedEdit();
  };

  const send = (alternate = false) => {
    if (editing) return saveQueuedEdit(editing.id);
    const msg = takeMessage();
    if (msg) sendMessage(msg, alternate ? alternateOf(followUp) : followUp);
  };

  return {
    agentId,
    text,
    citations,
    picker,
    attachment,
    editing: Boolean(editing),
    hasContent,
    followUp,
    send,
  };
}

type MessageDraft = ReturnType<typeof useMessageDraft>;

function useQueueCommands(
  chatId: string,
  editing: boolean,
  inputRef: RefObject<HTMLTextAreaElement | null>,
) {
  const queue = useChats((s) => s.queue).filter((m) => m.convoId === chatId);
  const canSteer = useChats((s) => canSteerRun(s, chatId));
  useCommandHandlers({
    "agent.sendQueuedNow": () => {
      const next = queue[0];
      if (!next || !canSteer) return false;
      steerQueued(next.id);
    },
    "agent.editQueued": () => {
      const latest = queue[queue.length - 1];
      const caretAtStart = (inputRef.current?.selectionStart ?? 0) === 0;
      if (!latest || editing || !caretAtStart) return false;
      editQueuedMessage(latest.id);
      inputRef.current?.focus();
    },
  });
}

function useWaitingOn(chatId: string) {
  const run = useChats((s) => s.runs[chatId]) ?? null;
  const approvals = useChats((s) => s.approvals);
  const questions = useChats((s) => s.questions);
  const call = useTalk((s) => (s.call?.chatId === chatId ? s.call : null));
  return { request: pendingCard(runRequests(run, { approvals, questions })), call };
}

type ChatComposerProps = {
  chatId: string;
  convo: Conversation | undefined;
  chat: ChatProvider;
  context: MailChatContext;
  onClearQuote?: () => void;
  files: ReturnType<typeof useComposerAttachments>;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onEditCitation: (id: string, anchor: DOMRect) => void;
  onSent: () => void;
  updateSettings: (patch: AgentSettingsPatch) => void;
  compact?: boolean;
  centered?: boolean;
};

type FormProps = ChatComposerProps & { message: MessageDraft };

export function ChatComposer(props: ChatComposerProps) {
  const {
    chatId,
    convo,
    chat,
    inputRef,
    updateSettings,
    compact = false,
    centered = false,
  } = props;
  const message = useMessageDraft(props);
  useQueueCommands(chatId, message.editing, inputRef);
  const { request, call } = useWaitingOn(chatId);
  const focusComposer = () => inputRef.current?.focus();

  const started = convo && convo.turns.length > 0;
  const agentPicker = (
    <AgentPicker
      providers={chat.state?.providers ?? []}
      active={chat.provider}
      agent={started ? openClawAgentId(convo.sessionId) : null}
      locked={Boolean(started)}
      featured={centered}
      onPick={(id, gatewayAgent) => updateSettings(agentPick(id, gatewayAgent))}
      returnFocus={focusComposer}
    />
  );

  return (
    <div className="relative shrink-0 px-3 pt-1 pb-3">
      {centered && !request && !call ? (
        <div className="mb-5 flex justify-center">{agentPicker}</div>
      ) : null}
      <div className="relative mx-auto w-full max-w-3xl">
        {message.picker.open ? <SkillPicker picker={message.picker} /> : null}
        {request ? (
          <PendingRequest
            key={request.key}
            agent={chat.name}
            request={request.request}
            pendingCount={request.count}
            onCancel={() => stopRun(chatId)}
          />
        ) : call ? (
          <TalkBar call={call} name={chat.name} compact={compact} />
        ) : (
          <MessageForm {...props} message={message}>
            <AgentControls
              chat={chat}
              agentPicker={centered ? null : agentPicker}
              focusComposer={focusComposer}
              updateSettings={updateSettings}
            />
          </MessageForm>
        )}
      </div>
    </div>
  );
}

function MessageForm({ children: controls, ...props }: FormProps & { children: ReactNode }) {
  const { chatId, convo, chat, compact = false, message } = props;
  const { agentId, picker, hasContent, editing, send, followUp } = message;
  return (
    <>
      {compact ? (
        <div className="surface-glass mb-(--workspace-gap) flex w-fit min-w-0 max-w-full items-center gap-1 rounded-pill p-0.5">
          {controls}
        </div>
      ) : null}
      <div className="composer-glass relative focus-within:border-input">
        <Attachments {...props} />
        {picker.activeSkill ? (
          <div className="px-4 pt-3">
            <SkillBadge name={picker.activeSkill.name} onRemove={picker.clear} />
          </div>
        ) : null}
        <div className={compact ? "flex items-end gap-1 p-1.5 ps-4" : undefined}>
          <MessageInput {...props} />
          <div
            className={cn(
              "flex min-w-0 items-center gap-workspace",
              compact ? "shrink-0" : "px-3 pb-3",
            )}
          >
            <AttachButton {...props} />
            {compact ? null : controls}
            <div className="flex shrink-0 items-center gap-1">
              {chat.provider?.talk && chat.usable && !hasContent ? (
                <TalkButton
                  chatId={chatId}
                  provider={agentId}
                  sessionId={convo?.sessionId ?? null}
                  name={chat.name}
                  compact={compact}
                />
              ) : null}
              <SendButton
                chatId={chatId}
                compact={compact}
                editing={editing}
                hasDraft={hasContent}
                send={send}
                followUp={followUp}
              />
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

function Attachments({ chatId, compact, files, message, onEditCitation }: FormProps) {
  const { mail, included, toggle } = message.attachment;
  return (
    <ComposerAttachments items={files.items} onRemove={files.remove} compact={compact}>
      {mail ? (
        <AttachmentChip
          compact={compact}
          name={mail.name}
          detail={mail.detail}
          title={included ? "Attached to this message" : "Not attached"}
          tile={<ContextKindIcon kind={mail.kind} />}
          off={!included}
          onClick={toggle}
        />
      ) : null}
      {message.citations.map((citation) => (
        <AttachmentChip
          compact={compact}
          key={citation.id}
          name={`“${citation.text}”`}
          detail={citation.comment || "Quote"}
          title={citation.comment ? `${citation.text}\n\n${citation.comment}` : citation.text}
          tile={<QuoteIcon />}
          onClick={(e) => onEditCitation(citation.id, e.currentTarget.getBoundingClientRect())}
          onRemove={() => removeCitation(chatId, citation.id)}
        />
      ))}
    </ComposerAttachments>
  );
}

function MessageInput({ chat, inputRef, files, compact, message }: FormProps) {
  const { text, picker, editing, send } = message;
  const canRemoveSkill = text === "" && Boolean(picker.activeSkill);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const action = composerShortcut(event.nativeEvent, {
      pickingSkill: picker.open,
      canRemoveSkill,
      editing,
    });
    if (!action) return;
    event.preventDefault();
    switch (action) {
      case "remove-skill":
        return picker.clear();
      case "next-skill":
        return picker.highlight(Math.min(picker.items.length - 1, picker.index + 1));
      case "previous-skill":
        return picker.highlight(Math.max(0, picker.index - 1));
      case "pick-skill":
        return picker.pick(picker.items[picker.index]!);
      case "dismiss-skills":
        return picker.dismiss();
      case "cancel-edit":
        return cancelQueuedEdit();
      case "send":
        return send(event.metaKey || event.ctrlKey);
    }
  };
  return (
    <Textarea
      ref={inputRef}
      value={text}
      onChange={(e) => picker.handleDraftChange(e.target.value)}
      onPaste={(e) => {
        const pasted = filesFromPaste(e.clipboardData);
        if (pasted.length === 0) return;
        e.preventDefault();
        void files.add(pasted);
      }}
      onKeyDown={onKeyDown}
      placeholder={compact ? "Ask anything" : "Ask anything, / for skills"}
      aria-label={`Message ${chat.name}`}
      rows={compact ? 1 : 2}
      className={cn(
        "min-h-0 rounded-none border-0 bg-transparent pb-1 leading-relaxed focus-visible:bg-transparent focus-visible:ring-0",
        compact
          ? "max-h-40 flex-1 p-0 py-1 text-sm leading-5"
          : "min-h-[calc(2lh+1.25rem)] max-h-[min(20rem,45vh)] px-4.5 pt-4",
      )}
    />
  );
}

function AttachButton({ files, inputRef, compact }: FormProps) {
  const filePickerRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <HintTooltip label="Attach files">
        <IconButton
          label="Attach files"
          size={compact ? "icon-sm" : "icon"}
          className="-ms-0.5 rounded-pill"
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => filePickerRef.current?.click()}
        >
          <PlusIcon className="size-4.5" />
        </IconButton>
      </HintTooltip>
      <input
        ref={filePickerRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const picked = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = "";
          void files.add(picked);
          inputRef.current?.focus();
        }}
      />
    </>
  );
}

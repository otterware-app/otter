import { useEffect, useRef, useState, type RefObject } from "react";
import { agentContribution } from "@otter/otter-web/extension-kit/extensions/registry";
import { PlusIcon, QuoteIcon } from "lucide-react";
import { COMPOSER_SURFACE } from "@otter/otter-web/extension-kit/editor/composer-surface";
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

export function ChatComposer({
  chatId,
  convo,
  chat,
  context,
  onClearQuote,
  files,
  inputRef,
  onEditCitation,
  onSent,
  updateSettings,
  compact = false,
  centered = false,
}: {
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
}) {
  const { provider, name: providerName, usable } = chat;
  const agentId = chat.id ?? "";
  const draft = useChats((s) => s.drafts[chatId] ?? "");
  const citations = useChats((s) => s.citations[chatId]) ?? NO_CITATIONS;
  const run = useChats((s) => s.runs[chatId]) ?? null;
  const queue = useChats((s) => s.queue);
  const approvals = useChats((s) => s.approvals);
  const questions = useChats((s) => s.questions);
  const [attach, setAttach] = useState(true);
  const filePickerRef = useRef<HTMLInputElement>(null);
  const followUp = useFollowUpBehavior();

  const picker = useSkillPicker(chatId, draft, agentId, usable, inputRef);
  const { activeSkill } = picker;
  // A fresh quote re-arms the attach toggle so it isn't silently dropped.
  const [attachedQuote, setAttachedQuote] = useState(context.quote);
  if (attachedQuote !== context.quote) {
    setAttachedQuote(context.quote);
    if (context.quote) setAttach(true);
  }

  const editing = useChats((s) => (s.editingQueued?.convoId === chatId ? s.editingQueued : null));
  // A queued message left in the composer would stay held: give it back on leaving the chat.
  useEffect(() => () => cancelQueuedEdit(chatId), [chatId]);

  const hasDraft = composerHasContent({
    draft,
    skill: activeSkill,
    files: files.count,
    citations: citations.length,
  });
  const compose = (): Outgoing | null => {
    // A chat's turns load first: sending before would start it over.
    if (!hasDraft || !usable || !convo?.loaded) return null;
    const taken = files.take();
    if (!taken) {
      toast.info("Attachments are still being added");
      return null;
    }
    const { staged, sent } = taken;
    const attached = attach ? context.attached : null;
    setDraft(chatId, "");
    picker.clear();
    setCitations(chatId, () => []);
    onSent();
    if (attached && context.quote) onClearQuote?.();
    return composeOutgoing({
      convoId: convo.id,
      agentId,
      draft,
      skill: activeSkill,
      citations,
      staged,
      sent,
      attached,
      mailReader: agentContribution(provider?.kind ?? "")?.mailReader,
    });
  };

  const alternateAction = alternateOf(followUp);

  const send = (alternate = false) => {
    if (editing) {
      saveQueuedEdit();
      return;
    }
    const msg = compose();
    if (msg) sendMessage(msg, alternate ? alternateAction : followUp);
  };

  const editQueued = (id: string) => {
    editQueuedMessage(id);
    inputRef.current?.focus();
  };
  const saveQueuedEdit = () => {
    if (!editing) return;
    const text = draft.trim();
    if (!text) return;
    updateQueued(editing.id, text);
    cancelQueuedEdit();
  };

  const stop = () => stopRun(chatId);

  const activeQueue = queue.filter((m) => m.convoId === chatId);
  const pending = pendingCard(runRequests(run, { approvals, questions }));
  const canSteer = useChats((s) => canSteerRun(s, chatId));
  useCommandHandlers({
    "agent.sendQueuedNow": () => {
      const next = activeQueue[0];
      if (!next || !canSteer) return false;
      steerQueued(next.id);
    },
    "agent.editQueued": () => {
      const latest = activeQueue[activeQueue.length - 1];
      const caretAtStart = (inputRef.current?.selectionStart ?? 0) === 0;
      if (!latest || editing || !caretAtStart) return false;
      editQueued(latest.id);
    },
  });

  const focusComposer = () => inputRef.current?.focus();

  const started = convo && convo.turns.length > 0;
  const agentPicker = (
    <AgentPicker
      providers={chat.state?.providers ?? []}
      active={provider}
      agent={started ? openClawAgentId(convo.sessionId) : null}
      locked={Boolean(started)}
      featured={centered}
      onPick={(id, gatewayAgent) => updateSettings(agentPick(id, gatewayAgent))}
      returnFocus={focusComposer}
    />
  );
  const controls = (
    <AgentControls
      chat={chat}
      agentPicker={centered ? null : agentPicker}
      focusComposer={focusComposer}
      updateSettings={updateSettings}
    />
  );
  const attached = context.attached;
  const call = useTalk((s) => (s.call?.chatId === chatId ? s.call : null));

  return (
    <div className="relative shrink-0 px-3 pt-1 pb-3">
      {centered && !pending && !call ? (
        <div className="mb-5 flex justify-center">{agentPicker}</div>
      ) : null}
      <div className="relative mx-auto w-full max-w-3xl">
        {picker.open ? <SkillPicker picker={picker} /> : null}
        {pending ? (
          <PendingRequest
            key={pending.key}
            agent={providerName}
            request={pending.request}
            pendingCount={pending.count}
            onCancel={stop}
          />
        ) : call ? (
          <TalkBar call={call} name={providerName} compact={compact} />
        ) : (
          <>
            {compact ? (
              <div className="surface-glass mb-(--workspace-gap) flex w-fit min-w-0 max-w-full items-center gap-1 rounded-pill p-0.5">
                {controls}
              </div>
            ) : null}
            <div
              className={cn(
                "relative",
                compact
                  ? "surface-glass rounded-3xl focus-within:outline-1 focus-within:outline-input"
                  : COMPOSER_SURFACE,
              )}
            >
              <ComposerAttachments items={files.items} onRemove={files.remove} compact={compact}>
                {/* The mail this message is about; click to leave it out. */}
                {attached ? (
                  <AttachmentChip
                    compact={compact}
                    name={attached.name}
                    detail={attached.detail}
                    title={attach ? "Attached to this message" : "Not attached"}
                    tile={<ContextKindIcon kind={attached.kind} />}
                    off={!attach}
                    onClick={() => setAttach((a) => !a)}
                  />
                ) : null}
                {citations.map((citation) => (
                  <AttachmentChip
                    compact={compact}
                    key={citation.id}
                    name={`“${citation.text}”`}
                    detail={citation.comment || "Quote"}
                    title={
                      citation.comment ? `${citation.text}\n\n${citation.comment}` : citation.text
                    }
                    tile={<QuoteIcon />}
                    onClick={(e) =>
                      onEditCitation(citation.id, e.currentTarget.getBoundingClientRect())
                    }
                    onRemove={() => removeCitation(chatId, citation.id)}
                  />
                ))}
              </ComposerAttachments>
              {activeSkill ? (
                <div className="px-4 pt-3">
                  <SkillBadge name={activeSkill.name} onRemove={picker.clear} />
                </div>
              ) : null}
              <div className={compact ? "flex items-end gap-1 p-1.5 ps-4" : undefined}>
                <Textarea
                  ref={inputRef}
                  value={draft}
                  onChange={(e) => picker.handleDraftChange(e.target.value)}
                  onPaste={(e) => {
                    const pasted = filesFromPaste(e.clipboardData);
                    if (pasted.length === 0) return;
                    e.preventDefault();
                    void files.add(pasted);
                  }}
                  onKeyDown={(event) => {
                    const action = composerShortcut(event.nativeEvent, {
                      pickingSkill: picker.open,
                      canRemoveSkill: draft === "" && Boolean(activeSkill),
                      editing: Boolean(editing),
                    });
                    if (!action) return;
                    event.preventDefault();
                    switch (action) {
                      case "remove-skill":
                        return picker.clear();
                      case "next-skill":
                        return picker.highlight(
                          Math.min(picker.items.length - 1, picker.index + 1),
                        );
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
                  }}
                  placeholder={compact ? "Ask anything" : "Ask anything, / for skills"}
                  aria-label={`Message ${providerName}`}
                  rows={compact ? 1 : 2}
                  className={cn(
                    "min-h-0 rounded-none border-0 bg-transparent pb-1 leading-relaxed focus-visible:bg-transparent focus-visible:ring-0",
                    compact
                      ? "max-h-40 flex-1 p-0 py-1 text-sm leading-5"
                      : "min-h-[calc(2lh+1.25rem)] max-h-[min(20rem,45vh)] px-4.5 pt-4",
                  )}
                />
                <div
                  className={cn(
                    "flex min-w-0 items-center gap-workspace",
                    compact ? "shrink-0" : "px-3 pb-3",
                  )}
                >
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
                      focusComposer();
                    }}
                  />

                  {compact ? null : controls}
                  <div className="flex shrink-0 items-center gap-1">
                    {provider?.talk && usable && !hasDraft ? (
                      <TalkButton
                        chatId={chatId}
                        provider={agentId}
                        sessionId={convo?.sessionId ?? null}
                        name={providerName}
                        compact={compact}
                      />
                    ) : null}

                    <SendButton
                      chatId={chatId}
                      compact={compact}
                      editing={Boolean(editing)}
                      hasDraft={hasDraft}
                      send={send}
                      followUp={followUp}
                    />
                  </div>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

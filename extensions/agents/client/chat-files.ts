import { useQuery, useQueryClient } from "@tanstack/react-query";
import { chatTabId, type ChatTabRef } from "@otter/contracts/chats";
import { attachmentPreview } from "@otter/client/file-preview";
import { mailApi } from "@otter/extension-mail/client/api";
import { mailIdentity } from "@otter/extension-mail/client/identity";
import { cachedMailboxSource } from "@otter/extension-mail/client/selection";
import { useAgentMailSelection } from "./chat-context.ts";
import { agentApi, type AgentId, type ChatChange } from "./api.ts";
import { get, useChats, type Conversation } from "./chat-state.ts";

/** An image a chat links to (a file of its session's), as a data URL to show. */
export async function readChatImage(
  provider: AgentId,
  sessionId: string | null,
  href: string,
): Promise<string> {
  const { owner } = get();
  const file = await agentApi.readFile(provider, sessionId ?? "", href);
  if (get().owner !== owner) throw new Error("The Otter account changed.");
  const preview = attachmentPreview(file.name, file.mimeType);
  if (preview?.kind !== "image") throw new Error("This file isn't an image.");
  return `data:${preview.mimeType};base64,${file.data}`;
}

/** A file a chat links to, when it's one that can be previewed. */
export async function readChatFile(provider: AgentId, sessionId: string | null, href: string) {
  const { owner } = get();
  const file = await agentApi.readFile(provider, sessionId ?? "", href);
  if (get().owner !== owner) throw new Error("The Otter account changed.");
  if (!attachmentPreview(file.name, file.mimeType))
    throw new Error("This file type can't be previewed.");
  return file;
}

export const chatFileKey = (
  provider: AgentId | undefined,
  sessionId: string | null | undefined,
  href: string,
  owner = get().owner,
) => ["chat-file", owner?.id, provider, sessionId, href] as const;

/** A file of the chat's session, as its tab shows it. */
export function useChatFile(convo: Conversation | undefined, href: string) {
  const owner = useChats((s) => s.owner);
  return useQuery({
    queryKey: chatFileKey(convo?.provider, convo?.sessionId, href, owner),
    enabled: Boolean(owner && convo),
    retry: false,
    queryFn: () => agentApi.readFile(convo!.provider, convo!.sessionId ?? "", href),
  });
}

/** Why a chat's file can't show: a chat that ran on another computer keeps its files there. */
export const chatFileProblem = (error: Error, convo: Conversation | undefined) =>
  convo?.device?.name ? `This file is on ${convo.device.name}, where the chat ran.` : error.message;

/** A file's tab title: its name. */
export const fileTabTitle = (href: string) => href.split(/[\\/]/).pop() || href;

const mailboxChanged = "This mailbox changed. Close this tab and reopen the conversation.";

/**
 * The message a mail tab of the chat shows: a thread's latest, or a draft's current version
 * (loaded into the cache to open).
 */
export function useChatTabMessage(ref: ChatTabRef | undefined, chatId: string) {
  const client = useQueryClient();
  const mail = ref?.kind === "thread" || ref?.kind === "draft" ? ref : null;
  const { owner, identity, ready, changed, source, accounts } = useAgentMailSelection(
    mail?.accountId ?? null,
    mail ? JSON.stringify([chatId, chatTabId(mail)]) : null,
  );
  const enabled = ready && !!mail && !changed && source !== undefined;
  const query = useQuery({
    queryKey: ["gmail:chatTabMessage", mail?.accountId, owner?.id, mail?.kind, mail?.id, source],
    enabled,
    staleTime: 30_000,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!enabled || !mail) return null;
      const assertCurrent = () => {
        if (
          signal.aborted ||
          get().owner !== owner ||
          mailIdentity.read() !== identity ||
          cachedMailboxSource(client, mail.accountId) !== source
        )
          throw new Error(mailboxChanged);
      };
      assertCurrent();
      if (mail.kind === "draft") {
        const version = await mailApi.getDraftVersion(mail.accountId, mail.id);
        assertCurrent();
        if (!version.messageId) throw new Error("This draft was sent or deleted.");
        await mailApi.loadDraftVersion(mail.accountId, mail.id, version.messageId);
        assertCurrent();
        return version.messageId;
      }
      const messages = await mailApi.getThread(mail.accountId, mail.id);
      assertCurrent();
      const last = messages.at(-1);
      if (!last) throw new Error("This conversation is no longer available.");
      return last.id;
    },
  });
  if (enabled) return { data: query.data, error: query.error };
  if (!mail || !ready || accounts.isPending) return { data: undefined, error: null };
  const reason = changed ? mailboxChanged : "This mailbox is unavailable.";
  return { data: undefined, error: accounts.error ?? new Error(reason) };
}

/**
 * Where something the agent changed opens beside the chat: mail as a tab, an event's page when
 * the app has pages (`pages`); null for what opens elsewhere.
 */
export function chatChangeTab(
  change: ChatChange,
  pages: boolean,
): { ref: ChatTabRef; title: string } | null {
  const { target } = change;
  if (target.kind === "thread" || target.kind === "draft")
    return {
      ref: { kind: target.kind, accountId: target.accountId, id: target.id },
      title: change.title,
    };
  if (target.kind === "event" && target.url && pages)
    return { ref: { kind: "page", url: target.url }, title: change.title };
  return null;
}

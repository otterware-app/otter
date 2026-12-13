import { useCallback, useState } from "react";
import { useMailChatContext, type QuoteContext } from "@otter/client/agents/chat-context";
import { useChats, type ChatsState } from "@otter/client/agents/chat-store";
import { useMailSearchProfile } from "@otter/client/mail/search-profile";
import type { MessageSummary } from "@otter/client/mail/types";
import { searchOwner } from "../mail/search/scope";

type Scope = { owner: ChatsState["owner"]; mailboxes: string };
type Draft = { scope: Scope; rows: MessageSummary[]; quote: QuoteContext | null };

export function useAgentMail({
  accountIds,
  readerAccount,
  selectedMessageId,
  chatWindowOpen,
}: {
  accountIds: string[];
  readerAccount: string | null;
  selectedMessageId: string | null;
  chatWindowOpen: boolean;
}) {
  const profile = useMailSearchProfile();
  const mailboxes = searchOwner(profile?.scopeKey, accountIds);
  const owner = useChats((state) => state.owner);
  const ready = !!owner && owner.userId === profile?.userId;
  const [draft, setDraft] = useState<Draft>(() => ({
    scope: { owner, mailboxes },
    rows: [],
    quote: null,
  }));
  const { scope } = draft;
  const current = scope.owner === owner && scope.mailboxes === mailboxes;
  if (!current) setDraft({ scope: { owner, mailboxes }, rows: [], quote: null });
  else if (!chatWindowOpen && draft.quote) setDraft({ ...draft, quote: null });

  // Keep the open conversation bound to the profile that opened it, even when both
  // profiles have the same mailbox and message IDs. A new selection can attach again.
  const [reader, setReader] = useState({ readerAccount, selectedMessageId, owner });
  if (
    reader.readerAccount !== readerAccount ||
    reader.selectedMessageId !== selectedMessageId ||
    (!reader.owner && owner)
  )
    setReader({ readerAccount, selectedMessageId, owner });

  const onSelectionChange = useCallback(
    (rows: MessageSummary[]) => {
      if (!ready) return;
      setDraft((d) => (d.scope === scope && (d.rows.length || rows.length) ? { ...d, rows } : d));
    },
    [scope, ready],
  );
  const onQuote = useCallback(
    (quote: QuoteContext) => {
      if (!ready || !chatWindowOpen) return;
      setDraft((d) => (d.scope === scope ? { ...d, quote } : d));
    },
    [scope, ready, chatWindowOpen],
  );
  const clearQuote = useCallback(() => {
    setDraft((d) => (d.scope === scope && d.quote ? { ...d, quote: null } : d));
  }, [scope]);

  const attach = current && ready;
  const read =
    attach && owner === reader.owner && readerAccount && accountIds.includes(readerAccount);
  const context = useMailChatContext({
    accountId: read && selectedMessageId ? readerAccount : null,
    messageId: read ? selectedMessageId : null,
    selectedRows: attach
      ? draft.rows.filter((row) => row.accountId && accountIds.includes(row.accountId))
      : [],
    quote:
      attach && chatWindowOpen && draft.quote && accountIds.includes(draft.quote.accountId)
        ? draft.quote
        : null,
  });
  return { context, onSelectionChange, onQuote, clearQuote };
}

export type AgentMail = ReturnType<typeof useAgentMail>;

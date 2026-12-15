import type { QuoteContext } from "@otter/contracts/mail-model";
import { useCallback, useState } from "react";
import {
  useAgentMailSelection,
  useMailChatContext,
} from "@otter/extension-agents/client/chat-context";
import type { ChatsState } from "@otter/extension-agents/client/chat-store";
import { useMailSearchProfile } from "@otter/extension-mail/client/search-profile";
import type { MessageSummary } from "@otter/extension-mail/client/types";
import { searchOwner } from "@otter/extension-mail/ui/search/scope";

type Scope = { owner: ChatsState["owner"]; mailboxes: string };
type Draft = { scope: Scope; rows: MessageSummary[]; quote: QuoteContext | null };

export function useAgentMail({
  accountIds,
  readerAccount,
  selectedMessageId,
  agentPanelOpen,
}: {
  accountIds: string[];
  readerAccount: string | null;
  selectedMessageId: string | null;
  agentPanelOpen: boolean;
}) {
  const [composer, setComposer] = useState<{ accountId?: string; messageId?: string }>();
  const account = composer ? (composer.accountId ?? null) : readerAccount;
  const message = composer ? (composer.messageId ?? null) : selectedMessageId;
  const profile = useMailSearchProfile();
  const mailboxes = searchOwner(profile?.scopeKey, accountIds);
  const { owner, ready, changed, source } = useAgentMailSelection(
    account,
    message ? JSON.stringify([account, message]) : null,
  );
  const [draft, setDraft] = useState<Draft>(() => ({
    scope: { owner, mailboxes },
    rows: [],
    quote: null,
  }));
  const { scope } = draft;
  const current = scope.owner === owner && scope.mailboxes === mailboxes;
  if (!current) {
    setComposer(undefined);
    setDraft({ scope: { owner, mailboxes }, rows: [], quote: null });
  } else if (!agentPanelOpen && draft.quote) setDraft({ ...draft, quote: null });

  const onSelectionChange = useCallback(
    (rows: MessageSummary[]) => {
      if (!ready) return;
      setDraft((d) => (d.scope === scope && (d.rows.length || rows.length) ? { ...d, rows } : d));
    },
    [scope, ready],
  );
  const onQuote = useCallback(
    (quote: QuoteContext) => {
      if (!ready || !agentPanelOpen) return;
      setDraft((d) => (d.scope === scope ? { ...d, quote } : d));
    },
    [scope, ready, agentPanelOpen],
  );
  const clearQuote = useCallback(() => {
    setDraft((d) => (d.scope === scope && d.quote ? { ...d, quote: null } : d));
  }, [scope]);

  const attach = current && ready;
  const read =
    attach &&
    !changed &&
    source !== undefined &&
    account &&
    (composer || accountIds.includes(account));
  const context = useMailChatContext({
    accountId: read && message ? account : null,
    messageId: read ? message : null,
    selectedRows:
      attach && !composer
        ? draft.rows.filter((row) => row.accountId && accountIds.includes(row.accountId))
        : [],
    quote:
      !composer &&
      attach &&
      agentPanelOpen &&
      draft.quote &&
      accountIds.includes(draft.quote.accountId)
        ? draft.quote
        : null,
  });
  return { context, onSelectionChange, onQuote, clearQuote, setComposer };
}

export type AgentMail = ReturnType<typeof useAgentMail>;

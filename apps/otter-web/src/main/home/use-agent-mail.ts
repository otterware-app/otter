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
type Picked = { scope: Scope; rows: MessageSummary[]; quote: QuoteContext | null };
type Composer = { accountId?: string; messageId?: string };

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
  const [composer, setComposer] = useState<Composer>();
  const { account, message } = composer
    ? { account: composer.accountId ?? null, message: composer.messageId ?? null }
    : { account: readerAccount, message: selectedMessageId };
  const profile = useMailSearchProfile();
  const mailboxes = searchOwner(profile?.scopeKey, accountIds);
  const { owner, ready, changed, source } = useAgentMailSelection(
    account,
    message ? JSON.stringify([account, message]) : null,
  );
  const { picked, inScope, ...pickers } = usePickedMail({
    scope: { owner, mailboxes },
    ready,
    agentPanelOpen,
    onScopeChange: () => setComposer(undefined),
  });

  const attachable = inScope && ready;
  const isOwn = (accountId: string | null | undefined) =>
    accountId != null && accountIds.includes(accountId);
  const openMailAttachable =
    attachable && !changed && source !== undefined && Boolean(composer ? account : isOwn(account));
  const context = useMailChatContext({
    ...(openMailAttachable ? openMail(account, message) : openMail(null, null)),
    ...(attachable && !composer
      ? pickedMail(picked, isOwn, agentPanelOpen)
      : { selectedRows: [], quote: null }),
  });
  return { context, ...pickers, setComposer };
}

const openMail = (account: string | null, message: string | null) => ({
  accountId: message ? account : null,
  messageId: message,
});

const pickedMail = (
  { rows, quote }: Picked,
  isOwn: (accountId: string | undefined) => boolean,
  quotes: boolean,
) => ({
  selectedRows: rows.filter((row) => isOwn(row.accountId)),
  quote: quotes && isOwn(quote?.accountId) ? quote : null,
});

function usePickedMail({
  scope: { owner, mailboxes },
  ready,
  agentPanelOpen,
  onScopeChange,
}: {
  scope: Scope;
  ready: boolean;
  agentPanelOpen: boolean;
  onScopeChange: () => void;
}) {
  const [picked, setPicked] = useState<Picked>(() => ({
    scope: { owner, mailboxes },
    rows: [],
    quote: null,
  }));
  const { scope } = picked;
  const inScope = scope.owner === owner && scope.mailboxes === mailboxes;
  if (!inScope) {
    onScopeChange();
    setPicked({ scope: { owner, mailboxes }, rows: [], quote: null });
  } else if (!agentPanelOpen && picked.quote) setPicked({ ...picked, quote: null });

  const onSelectionChange = useCallback(
    (rows: MessageSummary[]) => {
      if (!ready) return;
      setPicked((d) => (d.scope === scope && (d.rows.length || rows.length) ? { ...d, rows } : d));
    },
    [scope, ready],
  );
  const onQuote = useCallback(
    (quote: QuoteContext) => {
      if (!ready || !agentPanelOpen) return;
      setPicked((d) => (d.scope === scope ? { ...d, quote } : d));
    },
    [scope, ready, agentPanelOpen],
  );
  const clearQuote = useCallback(() => {
    setPicked((d) => (d.scope === scope && d.quote ? { ...d, quote: null } : d));
  }, [scope]);
  return { picked, inScope, onSelectionChange, onQuote, clearQuote };
}

export type AgentMail = ReturnType<typeof useAgentMail>;

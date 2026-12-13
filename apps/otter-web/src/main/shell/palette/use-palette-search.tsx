import { useMemo } from "react";
import { useDebouncedValue, useSearchMessages } from "@otter/extension-mail/client/hooks";
import type { MailAccount, MessageSummary } from "@otter/extension-mail/client/types";
import { useExtensionPaletteSearches } from "../../extensions/slots";
import { settledQuery } from "@otter/extension-mail/ui/search/scope";
import { useExtensionResults } from "./extension-results";
import { mailResults } from "./mail-results";

export function usePaletteSearch(
  query: string,
  scopeKey: string | undefined,
  accounts: MailAccount[],
  onOpenMessage: (message: MessageSummary) => void,
) {
  const text = query.trim();
  const settled = settledQuery(text, useDebouncedValue(text, 150));
  const search = useSearchMessages(settled, null, !!scopeKey && !!settled);
  const messages = search.data?.pages[0]?.messages;
  const mail = useMemo(
    () => (settled && messages ? mailResults(messages, accounts, onOpenMessage) : []),
    [settled, messages, accounts, onOpenMessage],
  );
  const extensions = useExtensionResults(useExtensionPaletteSearches(), settled, scopeKey);
  return {
    results: [...mail, ...extensions.groups],
    searching: !!text && (!settled || search.isLoading || extensions.searching),
  };
}

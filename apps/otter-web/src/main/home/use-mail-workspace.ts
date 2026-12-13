import { useEffect, useMemo, useRef } from "react";
import { useHandlers } from "@otter/client/use-latest";
import { count, track } from "@otter/client/usage";
import {
  useGlobalSyncStatus,
  useWriteFailureToasts,
  useExternalMailChanges,
} from "@otter/extension-mail/client/hooks";
import type { useMailboxes } from "../mailboxes";
import { useManualSync } from "@otter/extension-mail/ui/use-manual-sync";
import { useSignInAlerts } from "@otter/extension-mail/ui/sync-health";
import { useMailLinks, useMailView } from "./mail";
import type { HomeRoutes } from "./use-routes";
import { useMailSearch } from "./use-search";

export function useMailWorkspace(
  routes: HomeRoutes,
  mailboxes: ReturnType<typeof useMailboxes>,
  closePeek: () => void,
) {
  const accountIds = useMemo(
    () => mailboxes.accounts.map((account) => account.id),
    [mailboxes.accounts],
  );
  const view = useMailView(routes, mailboxes);
  const links = useMailLinks(routes, mailboxes, closePeek);
  const { mode: search, openSearch } = useMailSearch(routes, accountIds, closePeek);
  const globalSync = useGlobalSyncStatus(accountIds);
  const syncNow = useManualSync(accountIds, globalSync.anySyncing);
  useWriteFailureToasts();
  useSignInAlerts();
  useExternalMailChanges();

  const { selectedMessageId } = view;
  useEffect(() => {
    if (!selectedMessageId) return;
    track("first_conversation_opened");
    count("conversations_opened");
  }, [selectedMessageId]);

  const advanceRef = useRef<(fromMessageId: string) => boolean>(() => false);
  const closeMessage = () => routes.go({ messageId: null });
  const commands = useHandlers({
    closeMessage,
    goToSpace: links.goToSpace,
    selectMessage: links.handleSelectMessage,
    advanceReader() {
      if (!selectedMessageId || !advanceRef.current(selectedMessageId)) closeMessage();
    },
    composeFromSidebar() {
      closePeek();
      routes.compose.openCompose();
    },
    showConversation: () => routes.go({ focusId: null }),
    composeTo: (email: string) =>
      routes.compose.openCompose({ to: email, cc: "", subject: "", body: "" }),
    searchSender: (email: string) => openSearch(`from:${email}`),
  });
  return {
    ...view,
    mailboxes,
    accountIds,
    links,
    commands,
    search,
    openSearch,
    advanceRef,
    globalSync,
    syncNow,
  };
}

export type MailWorkspace = ReturnType<typeof useMailWorkspace>;

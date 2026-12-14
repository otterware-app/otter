import { Suspense, type ReactNode } from "react";
import { ArrowLeftIcon } from "lucide-react";
import { EmptyState } from "@otter/ui/components/empty-state";
import { Button, IconButton } from "@otter/ui/components/button";
import { HintTooltip } from "@otter/ui/components/tooltip";
import type { MailboxLabels } from "../mailboxes";
import { MessageList } from "@otter/extension-mail/ui/message-list";
import { MessageReader } from "@otter/extension-mail/ui/message-reader";
import { PanelControlSlot, TitlebarInset, TitleControls, TitleTrailing } from "../shell/top-bar";
import { ShortcutText } from "../keybindings/store";
import { MailFrame } from "./pane-frame";
import type { AgentMail } from "./use-agent-mail";
import type { HomePanels } from "./use-panels";
import type { MailWorkspace } from "./use-mail-workspace";
import type { HomeRoutes } from "./use-routes";

// Left to CSS (the root's data attributes) and made once: the list then keeps its props, and
// skips re-rendering, when the sidebar or a panel opening flips the layout.
const LIST_LEADING = (
  <span className="contents [[data-sidebar-open=true]_&]:hidden">
    <TitlebarInset />
  </span>
);
const LIST_TRAILING = (
  <span className="hidden [[data-mail-layout=full][data-panel-toggle=true]_&]:contents">
    <PanelControlSlot />
  </span>
);
type ReaderProps = {
  mail: MailWorkspace;
  panels: HomePanels;
  onOpenChat: () => void;
  onQuote: AgentMail["onQuote"];
};

function Reader({ mail, panels, onOpenChat, onQuote }: ReaderProps) {
  const { readerAccount, focusedMessageId, selectedMessageId, links, search, commands } = mail;
  const {
    sidebarOpen,
    showPanelToggle,
    panes: { fullInbox },
  } = panels;
  const readerLeading = fullInbox ? (
    <>
      {sidebarOpen ? null : <TitlebarInset />}
      <HintTooltip label="Back to message list" hint={<ShortcutText command="message.close" />}>
        <IconButton label="Back to message list" onClick={commands.closeMessage}>
          <ArrowLeftIcon className="size-4" />
        </IconButton>
      </HintTooltip>
    </>
  ) : undefined;
  const mailboxLabels: MailboxLabels | undefined = (
    search ? search.accountIds.length > 1 : mail.spansMailboxes
  )
    ? "all"
    : mail.alias
      ? undefined
      : "aliases";
  return (
    <MessageReader
      titleLeading={readerLeading}
      titleTrailing={<TitleTrailing showPanelToggle={showPanelToggle} />}
      accountId={readerAccount ?? ""}
      messageId={focusedMessageId ?? selectedMessageId}
      listLabelId={mail.listLabelId}
      alias={mail.alias}
      mailboxLabels={mailboxLabels}
      autoFocusDraft={links.autoFocusDraft}
      single={focusedMessageId != null}
      onShowConversation={commands.showConversation}
      onDeselect={commands.closeMessage}
      onAdvance={commands.advanceReader}
      onOpenChat={onOpenChat}
      onQuote={onQuote}
      onComposeTo={commands.composeTo}
      onSearchSender={commands.searchSender}
    />
  );
}

function EmptyMail({ disabled, onAccounts }: { disabled: boolean; onAccounts: () => void }) {
  return (
    <div className="flex h-full items-center justify-center">
      {disabled ? (
        <EmptyState
          title="No mailboxes"
          description="Mail is turned off for each of your accounts."
          actions={
            <Button size="sm" onClick={onAccounts}>
              Open Accounts
            </Button>
          }
        />
      ) : (
        <EmptyState title="No account selected" description="Select a mailbox from the sidebar." />
      )}
    </div>
  );
}

export function MailPanes({
  mail,
  panels,
  routes,
  agentMail,
  onOpenChat,
  ownsMain,
  hasAccounts,
  children,
}: {
  mail: MailWorkspace;
  panels: HomePanels;
  routes: HomeRoutes;
  agentMail: AgentMail;
  onOpenChat: () => void;
  ownsMain: boolean;
  hasAccounts: boolean;
  children: ReactNode;
}) {
  const {
    settings: { settingsRoute, openSettings },
    compose: { composeOpen },
  } = routes;
  const { selectedMessageId, readerAccount, commands, globalSync } = mail;
  const {
    sidebarOpen,
    showPanelToggle,
    panes: { fullInbox, list },
    content: { listVisible, showMain },
  } = panels;
  const composing = composeOpen && !!mail.composeAccountId;
  const readerOwnsBand = !settingsRoute && !composing && !!readerAccount && !!selectedMessageId;
  const showTitle = !readerOwnsBand && !(ownsMain && !settingsRoute && !composeOpen);
  const external = !!settingsRoute || composing || ownsMain;
  return (
    <MailFrame
      pane={list}
      layout={panels.content}
      split={panels.split}
      fullInbox={fullInbox}
      list={
        <MessageList
          headerLeading={LIST_LEADING}
          headerTrailing={LIST_TRAILING}
          accountId={mail.listAccount ?? ""}
          alias={mail.alias?.id}
          labelId={mail.selectedLabelId}
          combined={mail.combined}
          accountIds={mail.accountIds}
          accounts={mail.mailboxes.accounts}
          selectedMessageId={selectedMessageId}
          selectedAccountId={readerAccount}
          focusedMessageId={mail.focusedMessageId}
          onSelectMessage={commands.selectMessage}
          onDeselect={commands.closeMessage}
          advanceRef={mail.advanceRef}
          onSelectionChange={agentMail.onSelectionChange}
          onOpenChat={onOpenChat}
          onGlobalSearch={mail.openSearch}
          search={mail.search}
        />
      }
    >
      {showTitle ? (
        <TitleControls
          leading={!sidebarOpen && !listVisible ? <TitlebarInset /> : null}
          syncing={globalSync.syncing}
          syncLabel={globalSync.label}
          showPanelToggle={showPanelToggle}
        />
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col">
        <Suspense fallback={null}>
          {external ? (
            children
          ) : !readerAccount ? (
            <EmptyMail
              disabled={hasAccounts && !mail.mailboxes.tabs.length}
              onAccounts={() => openSettings({ pane: "accounts" })}
            />
          ) : showMain ? (
            <Reader
              mail={mail}
              panels={panels}
              onOpenChat={onOpenChat}
              onQuote={agentMail.onQuote}
            />
          ) : null}
        </Suspense>
      </div>
    </MailFrame>
  );
}

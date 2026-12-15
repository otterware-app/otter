import { listRowId } from "../../client/list-keys.ts";
import { capabilitiesOf } from "../../client/capabilities.ts";
import { useLabels, useMarkLabelRead, useMessages, useSyncStatus } from "../../client/hooks.ts";
import { folderName } from "../../client/label-names.ts";
import { addressesOf } from "../../client/send-from.ts";
import type { MailLabel, MessageSummary, SyncStatus } from "../../client/types.ts";
import { useTheme } from "@otter/ui-native/theme";
import { Stack } from "expo-router";
import { useCallback, useMemo } from "react";
import { View } from "react-native";
import { LayoutAnimationConfig } from "react-native-reanimated";

import { benchmarkMailbox } from "@otter/otter-mail-mobile/extension-kit/core";
import { usePreference } from "@otter/otter-mail-mobile/extension-kit/settings/preferences";
import { BenchmarkStatus } from "../benchmark-status.tsx";
import { composeMailbox } from "../compose/compose-model.ts";
import { useRecoveries, useRecoveryOwner } from "../draft-recovery.ts";
import { folderActions } from "../folder-actions.ts";
import { MailRow } from "../mail-row.tsx";
import type { Mailbox } from "../mailboxes.ts";
import { useAgentsInstalled } from "../send-to-agent.ts";
import { useVerificationCandidates } from "../verification-code.ts";
import { FolderHeader, MailboxToolbar } from "./mailbox-header.tsx";
import { MessageList } from "./message-list.tsx";
import { toggle, unread } from "./rows.ts";
import { SelectionBar, type SetSelection } from "./selection-bar.tsx";
import { swipeActions, useListActions } from "./use-list-actions.ts";
import { useMailboxList } from "./use-mailbox-list.ts";
import { useRowMenu } from "./use-row-menu.tsx";

const noLabels: MailLabel[] = [];
const syncFlags = ({ signInNeeded, syncing }: SyncStatus) => ({ signInNeeded, syncing });

export function MailboxList({
  mailbox,
  label,
  mailboxes,
  selected,
  setSelected,
}: {
  mailbox: Mailbox;
  label: string;
  mailboxes: Mailbox[];
  selected: Set<string> | null;
  setSelected: SetSelection;
}) {
  const { account, alias, look } = mailbox;
  const owner = useRecoveryOwner();
  const recoveries = useRecoveries(owner, label === "DRAFT").data;
  const drafts = useMemo(
    () =>
      label === "DRAFT"
        ? recoveries?.filter(
            (draft) => composeMailbox(mailboxes, undefined, draft)?.look.id === look.id,
          )
        : undefined,
    [label, recoveries, mailboxes, look.id],
  );
  const labels = useLabels(account.id, alias);
  const currentLabels = labels.data ?? noLabels;
  const messages = useMessages(account.id, label, alias);
  const sync = useSyncStatus(account.id, syncFlags);
  const signInNeeded = Boolean(account.signedOut || sync?.signInNeeded);
  const state = useMailboxList({
    messages,
    labels,
    drafts,
    syncAccounts: signInNeeded ? [] : [account.id],
  });
  const { all, listed } = state;
  const actions = useListActions(account, label, currentLabels, state.animate);
  const markLabelRead = useMarkLabelRead();
  const theme = useTheme();
  const agents = useAgentsInstalled();
  const rowMenu = useRowMenu(account, label, currentLabels, actions, agents);
  const capabilities = capabilitiesOf(account);
  const title =
    folderName(label, capabilities) ??
    currentLabels.find((folder) => folder.id === label)?.name ??
    "Mail";
  const { bin } = folderActions(label);
  const benchmark = benchmarkMailbox?.accountId === account.id ? benchmarkMailbox : undefined;
  const fullWidth = usePreference("otter:full-width-rows") === "true";
  const codes = useVerificationCandidates(listed, !benchmark && !selected && label !== "DRAFT");
  const own = useMemo(() => addressesOf(account), [account]);

  const renderMessage = useCallback(
    (message: MessageSummary) => (
      <MailRow
        message={message}
        account={look.id}
        label={label}
        own={own}
        codeAccount={codes.has(message.threadId) ? account.id : undefined}
        trashCode={bin ? undefined : () => actions.act("trash", [message])}
        flagged={!capabilities.stars}
        fullWidth={fullWidth}
        selected={selected?.has(listRowId(message))}
        onSelect={
          selected
            ? () => setSelected((current) => current && toggle(current, listRowId(message)))
            : undefined
        }
        {...swipeActions(theme, label, actions, message)}
        menu={selected ? undefined : rowMenu(message)}
      />
    ),
    [
      look.id,
      label,
      own,
      codes,
      account.id,
      bin,
      actions,
      capabilities.stars,
      fullWidth,
      selected,
      setSelected,
      theme,
      rowMenu,
    ],
  );

  function markAllRead() {
    if (alias || label === "ALL_MAIL") actions.act("read", all.filter(unread));
    else markLabelRead.mutate({ accountId: account.id, labelId: label });
  }

  return (
    <View style={{ flex: 1 }}>
      {!selected ? (
        <MailboxToolbar look={look} title={title}>
          <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel="More">
            <Stack.Toolbar.MenuAction
              icon="checkmark.circle"
              disabled={listed.length === 0}
              onPress={() => setSelected(new Set())}
            >
              Select messages
            </Stack.Toolbar.MenuAction>
            <Stack.Toolbar.MenuAction
              icon="envelope.open"
              disabled={!all.some(unread)}
              onPress={markAllRead}
            >
              Mark all as read
            </Stack.Toolbar.MenuAction>
          </Stack.Toolbar.Menu>
        </MailboxToolbar>
      ) : null}
      <MessageList
        title={title}
        state={state}
        renderMessage={renderMessage}
        syncing={!signInNeeded && sync?.syncing}
        header={
          benchmark ? (
            <BenchmarkStatus
              accountId={account.id}
              stageChanges={benchmark.stageChanges}
              scrollTo={benchmark.auto ? state.scrollTo : undefined}
            />
          ) : (
            <FolderHeader
              mailbox={mailbox}
              label={label}
              title={title}
              labels={currentLabels}
              drafts={drafts}
              signInNeeded={signInNeeded}
              state={state}
            />
          )
        }
      />
      <LayoutAnimationConfig skipEntering>
        {selected ? (
          <SelectionBar
            selected={selected}
            setSelected={setSelected}
            listed={listed}
            account={account}
            label={label}
            labels={currentLabels}
            actions={actions}
            agents={agents}
          />
        ) : null}
      </LayoutAnimationConfig>
    </View>
  );
}

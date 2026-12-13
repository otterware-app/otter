import { getAccountColor } from "@otter/client/account-style";
import { capabilitiesOf } from "../../client/capabilities.ts";
import { customFolderRules, memberName, type CustomMember } from "../../client/custom-mailboxes.ts";
import { useCombinedMessages, useLabels } from "../../client/hooks.ts";
import { addressesOf } from "../../client/send-from.ts";
import type { MessageSummary } from "../../client/types.ts";
import { useTheme } from "@otter/ui-native/theme";
import { useCallback } from "react";
import { View } from "react-native";

import {
  customFolderName,
  customStars,
  useCustomFolderMenuSections,
} from "@otter/otter-mail-mobile/extension-kit/frame/mail-bar";
import { placeIcon } from "@otter/otter-mail-mobile/extension-kit/frame/mail-places";
import { setPlace } from "@otter/otter-mail-mobile/extension-kit/frame/navigation";
import { usePreference } from "@otter/otter-mail-mobile/extension-kit/settings/preferences";
import { MailRow } from "../mail-row.tsx";
import type { CustomBox } from "../mailboxes.ts";
import { lookId, memberOf, ownFolder } from "./custom-folders.ts";
import { MailboxFilters, MailboxToolbar } from "./mailbox-header.tsx";
import { MessageList } from "./message-list.tsx";
import { swipeActions, useListActions } from "./use-list-actions.ts";
import { useMailboxList } from "./use-mailbox-list.ts";

export function CustomMailboxList({ box, folder }: { box: CustomBox; folder: string }) {
  const { members, look } = box;
  const fullWidth = usePreference("otter:full-width-rows") === "true";
  const stars = customStars(box);
  const messages = useCombinedMessages(customFolderRules(members, folder));
  const state = useMailboxList({
    messages,
    syncAccounts: members
      .filter(({ account }) => !account.signedOut)
      .map(({ account }) => account.id),
  });
  const title = customFolderName(folder, stars);
  const sections = useCustomFolderMenuSections({
    box,
    selected: folder,
    onPick: (id) => setPlace(look.id, id),
  });
  const renderMessage = useCallback(
    (message: MessageSummary) => {
      const member = memberOf(members, message);
      return member ? (
        <MemberRow
          key={member.account.id}
          message={message}
          member={member}
          folder={folder}
          fullWidth={fullWidth}
          many={members.length > 1}
        />
      ) : null;
    },
    [members, folder, fullWidth],
  );
  return (
    <View style={{ flex: 1 }}>
      <MailboxToolbar look={look} title={title} />
      <MessageList
        title={title}
        state={state}
        renderMessage={renderMessage}
        emptyDetail={!members.length ? "None of its mailboxes is on this iPhone." : undefined}
        header={
          <MailboxFilters
            title={title}
            icon={placeIcon(folder, stars)}
            sections={sections}
            state={state}
          />
        }
      />
    </View>
  );
}

function MemberRow({
  message,
  member,
  folder,
  fullWidth,
  many,
}: {
  message: MessageSummary;
  member: CustomMember;
  folder: string;
  fullWidth: boolean;
  many: boolean;
}) {
  const theme = useTheme();
  const { account } = member;
  const label = ownFolder(member, folder);
  const labels = useLabels(account.id).data ?? [];
  const actions = useListActions(account, label, labels);
  return (
    <MailRow
      message={message}
      account={lookId(member)}
      label={label}
      own={addressesOf(account)}
      flagged={!capabilitiesOf(account).stars}
      fullWidth={fullWidth}
      mailbox={
        many
          ? {
              name: memberName(member),
              color: member.alias ? member.alias.color : getAccountColor(account),
            }
          : undefined
      }
      {...swipeActions(theme, label, actions, message)}
    />
  );
}

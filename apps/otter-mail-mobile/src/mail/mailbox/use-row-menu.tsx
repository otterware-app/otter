import { capabilitiesOf } from "@otter/client/mail/capabilities";
import { rowLabels } from "@otter/client/mail/rows";
import type { MailAccount, MailLabel, MessageSummary } from "@otter/client/mail/types";
import { agentMarkImage } from "@otter/ui-native/components/agent-mark";
import { useImage } from "expo-image";
import { Link } from "expo-router";
import { useCallback, useMemo } from "react";

import { folderActions } from "../folder-actions.ts";
import { hasLabels, labelChoices } from "../mail-actions.tsx";
import { mailPointer, sendToAgent } from "../send-to-agent.ts";
import { unread } from "./rows.ts";
import type { ListActions } from "./use-list-actions.ts";

// Expo Router looks for Link.Menu as a direct child of the row's Link.
export function useRowMenu(
  account: MailAccount,
  label: string,
  currentLabels: MailLabel[],
  actions: ListActions,
  agents: boolean,
) {
  const agentImage = useImage(agentMarkImage);
  const menuChoices = useMemo(
    () => ({
      label: labelChoices("label", account, currentLabels),
      move: labelChoices("move", account, currentLabels),
    }),
    [account, currentLabels],
  );

  return useCallback(
    (message: MessageSummary) => {
      const { act } = actions;
      const { canRestore, canReportJunk, destructive, destructiveTitle } = folderActions(label);
      const capabilities = capabilitiesOf(account);
      const labelsTitle = capabilities.foldersAndCategories ? "Categories" : "Labels";
      const has = (id: string) => rowLabels(message).includes(id);
      const choices = (kind: "label" | "move") =>
        menuChoices[kind].map(({ id, title }) => (
          <Link.MenuAction
            key={id}
            isOn={has(id)}
            onPress={() => actions.changeLabel(kind, id, [message])}
          >
            {title}
          </Link.MenuAction>
        ));
      const isUnread = unread(message);
      const starred = message.threadStarred ?? message.starred;
      const mark = capabilities.stars ? "star" : "flag";
      const markTitle = capabilities.stars ? "Star" : "Flag";
      return (
        <Link.Menu>
          <Link.Menu inline>
            {agents ? (
              <Link.MenuAction
                image={agentImage}
                imageRenderingMode="template"
                onPress={() => sendToAgent([mailPointer(account.email, message)])}
              >
                Send to agent
              </Link.MenuAction>
            ) : null}
            <Link.MenuAction
              icon={isUnread ? "envelope.open" : "envelope.badge"}
              onPress={() => act(isUnread ? "read" : "unread", [message])}
            >
              {isUnread ? "Mark as read" : "Mark as unread"}
            </Link.MenuAction>
            <Link.MenuAction
              icon={starred ? `${mark}.slash` : mark}
              onPress={() => act(starred ? "unstar" : "star", [message])}
            >
              {starred ? `Un${markTitle.toLowerCase()}` : markTitle}
            </Link.MenuAction>
            {hasLabels(account, currentLabels) ? (
              <Link.Menu title={labelsTitle} icon="tag">
                {choices("label")}
              </Link.Menu>
            ) : null}
            {capabilities.archiveFolder ? (
              <Link.Menu title="Move to" icon="folder">
                {choices("move")}
              </Link.Menu>
            ) : null}
          </Link.Menu>
          <Link.Menu inline>
            {actions.canArchive(message) ? (
              <Link.MenuAction icon="archivebox" onPress={() => act("archive", [message])}>
                Archive
              </Link.MenuAction>
            ) : null}
            {canRestore ? (
              <Link.MenuAction icon="tray.and.arrow.down" onPress={() => act("restore", [message])}>
                Move to Inbox
              </Link.MenuAction>
            ) : null}
            {canReportJunk ? (
              <Link.MenuAction icon="xmark.bin" onPress={() => act("junk", [message])}>
                Report junk
              </Link.MenuAction>
            ) : null}
            <Link.MenuAction icon="trash" destructive onPress={() => act(destructive, [message])}>
              {destructiveTitle}
            </Link.MenuAction>
          </Link.Menu>
        </Link.Menu>
      );
    },
    [account, label, currentLabels, actions, agents, agentImage, menuChoices],
  );
}

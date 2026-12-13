import { capabilitiesOf } from "@otter/client/mail/capabilities";
import type { MailAccount } from "@otter/client/mail/types";
import { agentMarkImage } from "@otter/ui-native/components/agent-mark";
import { useTheme } from "@otter/ui-native/theme";
import { useImage } from "expo-image";
import { Stack } from "expo-router";
import { useState } from "react";

import { folderActions } from "../folder-actions.ts";
import { hasLabels, labelChoices, LabelSheet, type LabelPicker } from "../mail-actions.tsx";
import { mailPointer, sendToAgent } from "../send-to-agent.ts";
import type { Conversation } from "./conversation.ts";
import type { useThreadActions } from "./use-thread-actions.ts";

export function ThreadToolbar({
  account,
  label,
  thread,
  actions,
  agents,
}: {
  account: MailAccount;
  label: string;
  thread: Conversation;
  actions: ReturnType<typeof useThreadActions>;
  agents: boolean;
}) {
  const theme = useTheme();
  const agentImage = useImage(agentMarkImage);
  const [labelPicker, setLabelPicker] = useState<LabelPicker | null>(null);
  const { summary, replyTo } = thread;
  const { act, compose, labels: currentLabels, changeLabel, canArchive } = actions;
  const { destructive, destructiveTitle, canRestore, canReportJunk } = folderActions(label);
  const caps = capabilitiesOf(account);
  const starred = summary.threadStarred;
  const flag = caps.stars ? "star" : "flag";
  const starTitle = starred ? (caps.stars ? "Unstar" : "Unflag") : caps.stars ? "Star" : "Flag";
  return (
    <>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          icon={starred ? (caps.stars ? "star.fill" : "flag.fill") : flag}
          tintColor={theme.colors.foreground}
          accessibilityLabel={starTitle}
          onPress={() => act(starred ? "unstar" : "star")}
        />
        <Stack.Toolbar.Menu
          icon="ellipsis"
          tintColor={theme.colors.foreground}
          accessibilityLabel="More"
        >
          <Stack.Toolbar.Menu inline>
            {replyTo ? (
              <Stack.Toolbar.MenuAction
                icon="arrowshape.turn.up.left.2"
                onPress={() => compose("replyAll", replyTo)}
              >
                Reply all
              </Stack.Toolbar.MenuAction>
            ) : null}
            {replyTo ? (
              <Stack.Toolbar.MenuAction
                icon="arrowshape.turn.up.right"
                onPress={() => compose("forward", replyTo)}
              >
                Forward
              </Stack.Toolbar.MenuAction>
            ) : null}
          </Stack.Toolbar.Menu>
          <Stack.Toolbar.Menu inline>
            <Stack.Toolbar.MenuAction
              icon={summary.threadUnread ? "envelope.open" : "envelope.badge"}
              onPress={() => act(summary.threadUnread ? "read" : "unread")}
            >
              {summary.threadUnread ? "Mark as read" : "Mark as unread"}
            </Stack.Toolbar.MenuAction>
            <Stack.Toolbar.MenuAction
              icon={starred ? `${flag}.slash` : flag}
              onPress={() => act(starred ? "unstar" : "star")}
            >
              {starTitle}
            </Stack.Toolbar.MenuAction>
            {hasLabels(account, currentLabels) ? (
              <Stack.Toolbar.Menu
                title={caps.foldersAndCategories ? "Categories" : "Labels"}
                icon="tag"
              >
                {labelChoices("label", account, currentLabels).map(({ id, title }) => (
                  <Stack.Toolbar.MenuAction
                    key={id}
                    isOn={summary.threadLabelIds.includes(id)}
                    onPress={() => changeLabel("label", id)}
                  >
                    {title}
                  </Stack.Toolbar.MenuAction>
                ))}
              </Stack.Toolbar.Menu>
            ) : null}
            {caps.archiveFolder ? (
              <Stack.Toolbar.MenuAction icon="folder" onPress={() => setLabelPicker("move")}>
                Move to
              </Stack.Toolbar.MenuAction>
            ) : null}
          </Stack.Toolbar.Menu>
          <Stack.Toolbar.Menu inline>
            {canArchive ? (
              <Stack.Toolbar.MenuAction icon="archivebox" onPress={() => act("archive")}>
                Archive
              </Stack.Toolbar.MenuAction>
            ) : null}
            {canRestore ? (
              <Stack.Toolbar.MenuAction icon="tray.and.arrow.down" onPress={() => act("restore")}>
                Move to Inbox
              </Stack.Toolbar.MenuAction>
            ) : null}
            {canReportJunk ? (
              <Stack.Toolbar.MenuAction icon="xmark.bin" onPress={() => act("junk")}>
                Report junk
              </Stack.Toolbar.MenuAction>
            ) : null}
            <Stack.Toolbar.MenuAction icon="trash" destructive onPress={() => act(destructive)}>
              {destructiveTitle}
            </Stack.Toolbar.MenuAction>
          </Stack.Toolbar.Menu>
        </Stack.Toolbar.Menu>
      </Stack.Toolbar>
      <Stack.Toolbar>
        {canArchive ? (
          <Stack.Toolbar.Button
            icon="archivebox"
            tintColor={theme.colors.foreground}
            onPress={() => act("archive")}
          >
            Archive
          </Stack.Toolbar.Button>
        ) : canRestore ? (
          <Stack.Toolbar.Button
            icon="tray.and.arrow.down"
            tintColor={theme.colors.foreground}
            onPress={() => act("restore")}
          >
            Move to Inbox
          </Stack.Toolbar.Button>
        ) : null}
        <Stack.Toolbar.Button
          icon="trash"
          tintColor={theme.colors.foreground}
          onPress={() => act(destructive)}
        >
          {destructiveTitle}
        </Stack.Toolbar.Button>
        <Stack.Toolbar.Spacer />
        {agents ? (
          <Stack.Toolbar.Button
            image={agentImage}
            iconRenderingMode="template"
            tintColor={theme.colors.foreground}
            onPress={() => sendToAgent([mailPointer(account.email, summary)])}
          >
            Send to agent
          </Stack.Toolbar.Button>
        ) : null}
        {summary.labelIds.includes("DRAFT") ? (
          <Stack.Toolbar.Button
            icon="square.and.pencil"
            tintColor={theme.colors.foreground}
            onPress={() => compose("draft", summary)}
          >
            Edit draft
          </Stack.Toolbar.Button>
        ) : replyTo ? (
          <Stack.Toolbar.Button
            icon="arrowshape.turn.up.left"
            tintColor={theme.colors.foreground}
            onPress={() => compose("reply", replyTo)}
          >
            Reply
          </Stack.Toolbar.Button>
        ) : null}
      </Stack.Toolbar>
      <LabelSheet
        kind={labelPicker}
        account={account}
        labels={currentLabels}
        threads={[summary]}
        onClose={() => setLabelPicker(null)}
        onChange={changeLabel}
      />
    </>
  );
}

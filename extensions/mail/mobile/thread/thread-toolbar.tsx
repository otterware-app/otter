import { capabilitiesOf } from "../../client/capabilities.ts";
import type { MailAccount } from "../../client/types.ts";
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

type ToolbarProps = {
  account: MailAccount;
  label: string;
  thread: Conversation;
  actions: ReturnType<typeof useThreadActions>;
  agents: boolean;
};

export function ThreadToolbar(props: ToolbarProps) {
  const [labelPicker, setLabelPicker] = useState<LabelPicker | null>(null);
  const { account, thread, actions } = props;
  return (
    <>
      <ThreadMenu {...props} onMove={() => setLabelPicker("move")} />
      <ThreadBar {...props} />
      <LabelSheet
        kind={labelPicker}
        account={account}
        labels={actions.labels}
        threads={[thread.summary]}
        onClose={() => setLabelPicker(null)}
        onChange={actions.changeLabel}
      />
    </>
  );
}

const ARCHIVE = { action: "archive", title: "Archive", icon: "archivebox" } as const;
const RESTORE = {
  action: "restore",
  title: "Move to Inbox",
  icon: "tray.and.arrow.down",
} as const;

function starToggle(stars: boolean | undefined, starred: boolean) {
  const shape = stars ? "star" : "flag";
  return starred
    ? ({
        action: "unstar",
        title: stars ? "Unstar" : "Unflag",
        buttonIcon: `${shape}.fill`,
        menuIcon: `${shape}.slash`,
      } as const)
    : ({
        action: "star",
        title: stars ? "Star" : "Flag",
        buttonIcon: shape,
        menuIcon: shape,
      } as const);
}

function readToggle(unread: boolean) {
  return unread
    ? ({ action: "read", title: "Mark as read", icon: "envelope.open" } as const)
    : ({ action: "unread", title: "Mark as unread", icon: "envelope.badge" } as const);
}

function ThreadMenu({
  account,
  label,
  thread: { summary, replyTo },
  actions,
  onMove,
}: ToolbarProps & { onMove: () => void }) {
  const { colors } = useTheme();
  const { act, compose, labels, changeLabel, canArchive } = actions;
  const { destructive, destructiveTitle, canRestore, canReportJunk } = folderActions(label);
  const caps = capabilitiesOf(account);
  const star = starToggle(caps.stars, summary.threadStarred);
  const read = readToggle(summary.threadUnread);
  return (
    <Stack.Toolbar placement="right">
      <Stack.Toolbar.Button
        icon={star.buttonIcon}
        tintColor={colors.foreground}
        accessibilityLabel={star.title}
        onPress={() => act(star.action)}
      />
      <Stack.Toolbar.Menu icon="ellipsis" tintColor={colors.foreground} accessibilityLabel="More">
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
          <Stack.Toolbar.MenuAction icon={read.icon} onPress={() => act(read.action)}>
            {read.title}
          </Stack.Toolbar.MenuAction>
          <Stack.Toolbar.MenuAction icon={star.menuIcon} onPress={() => act(star.action)}>
            {star.title}
          </Stack.Toolbar.MenuAction>
          {hasLabels(account, labels) ? (
            <Stack.Toolbar.Menu
              title={caps.foldersAndCategories ? "Categories" : "Labels"}
              icon="tag"
            >
              {labelChoices("label", account, labels).map(({ id, title }) => (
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
            <Stack.Toolbar.MenuAction icon="folder" onPress={onMove}>
              Move to
            </Stack.Toolbar.MenuAction>
          ) : null}
        </Stack.Toolbar.Menu>
        <Stack.Toolbar.Menu inline>
          {canArchive ? (
            <Stack.Toolbar.MenuAction icon={ARCHIVE.icon} onPress={() => act(ARCHIVE.action)}>
              {ARCHIVE.title}
            </Stack.Toolbar.MenuAction>
          ) : null}
          {canRestore ? (
            <Stack.Toolbar.MenuAction icon={RESTORE.icon} onPress={() => act(RESTORE.action)}>
              {RESTORE.title}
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
  );
}

function filingAction(canArchive: boolean, canRestore: boolean) {
  if (canArchive) return ARCHIVE;
  return canRestore ? RESTORE : null;
}

function writingAction({ summary, replyTo }: Conversation) {
  if (summary.labelIds.includes("DRAFT"))
    return {
      mode: "draft",
      message: summary,
      title: "Edit draft",
      icon: "square.and.pencil",
    } as const;
  if (!replyTo) return null;
  return {
    mode: "reply",
    message: replyTo,
    title: "Reply",
    icon: "arrowshape.turn.up.left",
  } as const;
}

function ThreadBar({ account, label, thread, actions, agents }: ToolbarProps) {
  const { colors } = useTheme();
  const agentImage = useImage(agentMarkImage);
  const { act, compose, canArchive } = actions;
  const { destructive, destructiveTitle, canRestore } = folderActions(label);
  const filing = filingAction(canArchive, canRestore);
  const writing = writingAction(thread);
  return (
    <Stack.Toolbar>
      {filing ? (
        <Stack.Toolbar.Button
          icon={filing.icon}
          tintColor={colors.foreground}
          onPress={() => act(filing.action)}
        >
          {filing.title}
        </Stack.Toolbar.Button>
      ) : null}
      <Stack.Toolbar.Button
        icon="trash"
        tintColor={colors.foreground}
        onPress={() => act(destructive)}
      >
        {destructiveTitle}
      </Stack.Toolbar.Button>
      <Stack.Toolbar.Spacer />
      {agents ? (
        <Stack.Toolbar.Button
          image={agentImage}
          iconRenderingMode="template"
          tintColor={colors.foreground}
          onPress={() => sendToAgent([mailPointer(account.email, thread.summary)])}
        >
          Send to agent
        </Stack.Toolbar.Button>
      ) : null}
      {writing ? (
        <Stack.Toolbar.Button
          icon={writing.icon}
          tintColor={colors.foreground}
          onPress={() => compose(writing.mode, writing.message)}
        >
          {writing.title}
        </Stack.Toolbar.Button>
      ) : null}
    </Stack.Toolbar>
  );
}

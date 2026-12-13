import { capabilitiesOf } from "../../client/capabilities.ts";
import type { MailAccount, MailLabel, MessageSummary } from "../../client/types.ts";
import { AgentMark } from "@otter/ui-native/components/agent-mark";
import { Glass, GlassGroup } from "@otter/ui-native/components/glass";
import { Icon } from "@otter/ui-native/components/icon";
import { MenuButton, type MenuAction } from "@otter/ui-native/components/menu-button";
import { Text } from "@otter/ui-native/components/text";
import { useTheme } from "@otter/ui-native/theme";
import { Stack } from "expo-router";
import { useState, type Dispatch, type SetStateAction } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { SlideInDown, SlideOutDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MailButton } from "@otter/otter-mail-mobile/extension-kit/frame/mail-bar";
import { folderActions } from "../folder-actions.ts";
import { hasLabels, LabelSheet, type LabelPicker, type MailAction } from "../mail-actions.tsx";
import { mailPointer, sendToAgent } from "../send-to-agent.ts";
import { clearSubmittedSelection } from "./rows.ts";
import type { ListActions } from "./use-list-actions.ts";

const barIn = SlideInDown.duration(200);
const barOut = SlideOutDown.duration(180);

export type SetSelection = Dispatch<SetStateAction<Set<string> | null>>;

export function SelectionBar({
  selected,
  setSelected,
  listed,
  account,
  label,
  labels,
  actions,
  agents,
}: {
  selected: Set<string>;
  setSelected: SetSelection;
  listed: MessageSummary[];
  account: MailAccount;
  label: string;
  labels: MailLabel[];
  actions: ListActions;
  agents: boolean;
}) {
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  const [labelPicker, setLabelPicker] = useState<LabelPicker | null>(null);
  const capabilities = capabilitiesOf(account);
  const { canRestore, canReportJunk, destructive, destructiveTitle } = folderActions(label);
  const picked = listed.filter(({ threadId }) => selected.has(threadId));
  const done = () => setSelected(clearSubmittedSelection(selected));
  const act = (action: MailAction) => actions.act(action, picked, done);
  const labelsTitle = capabilities.foldersAndCategories ? "Categories" : "Labels";
  const selectionActions: MenuAction[] = [
    { title: "Mark as read", icon: "envelope.open", onPress: () => act("read") },
    { title: "Mark as unread", icon: "envelope.badge", onPress: () => act("unread") },
    ...(hasLabels(account, labels)
      ? [{ title: labelsTitle, icon: "tag" as const, onPress: () => setLabelPicker("label") }]
      : []),
    ...(capabilities.archiveFolder
      ? [{ title: "Move to", icon: "folder" as const, onPress: () => setLabelPicker("move") }]
      : []),
    ...(canReportJunk
      ? [
          {
            title: "Report junk",
            icon: "xmark.bin" as const,
            onPress: () => act("junk"),
          },
        ]
      : []),
  ];
  return (
    <>
      <Stack.Screen
        options={{ title: picked.length ? `${picked.length} selected` : "Select messages" }}
      />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button icon="checkmark" onPress={done}>
          Done
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Animated.View
        entering={barIn}
        exiting={barOut}
        pointerEvents="box-none"
        style={[styles.selectionBar, { bottom: insets.bottom + 6 }]}
      >
        <GlassGroup spacing={12} style={styles.selectionGroup}>
          <MenuButton
            accessibilityLabel={`${picked.length} selected`}
            sections={[
              [
                {
                  title: picked.length === listed.length ? "Deselect all" : "Select all",
                  onPress: () =>
                    setSelected(
                      picked.length === listed.length
                        ? new Set()
                        : new Set(listed.map((message) => message.threadId)),
                    ),
                },
              ],
            ]}
          >
            <Glass interactive style={styles.selectionCount}>
              <Text size="lg">{picked.length} selected</Text>
            </Glass>
          </MenuButton>
          <View style={{ flex: 1 }} />
          <Glass interactive style={styles.selectionPill}>
            {agents ? (
              <MailButton
                title="Send to agent"
                disabled={!picked.length}
                onPress={() => {
                  sendToAgent(picked.map((message) => mailPointer(account.email, message)));
                  done();
                }}
              >
                <AgentMark size={23} color={theme.colors.foreground} />
              </MailButton>
            ) : null}
            {canRestore ? (
              <MailButton
                title="Move to Inbox"
                disabled={!picked.length}
                onPress={() => act("restore")}
              >
                <Icon name="tray.and.arrow.down" size={21} />
              </MailButton>
            ) : (
              <MailButton
                title="Archive"
                disabled={!picked.some(actions.canArchive)}
                onPress={() => act("archive")}
              >
                <Icon name="archivebox" size={21} />
              </MailButton>
            )}
            <MenuButton
              accessibilityLabel="Message actions"
              sections={[
                selectionActions.map((action) => ({ ...action, disabled: !picked.length })),
              ]}
            >
              <View style={[styles.selectionIcon, { opacity: picked.length ? 1 : 0.35 }]}>
                <Icon name="tag" size={21} />
              </View>
            </MenuButton>
            <MailButton
              title={destructive === "discard" ? "Discard drafts" : destructiveTitle}
              disabled={!picked.length}
              onPress={() => act(destructive)}
            >
              <Icon name="trash" size={21} />
            </MailButton>
          </Glass>
        </GlassGroup>
      </Animated.View>
      <LabelSheet
        kind={labelPicker}
        account={account}
        labels={labels}
        threads={picked}
        onClose={() => setLabelPicker(null)}
        onChange={(kind, id) => actions.changeLabel(kind, id, picked, done)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  selectionBar: {
    position: "absolute",
    left: 16,
    right: 16,
  },
  selectionGroup: {
    flexDirection: "row",
    alignItems: "center",
  },
  selectionPill: { flexDirection: "row", alignItems: "center", padding: 2 },
  selectionCount: { justifyContent: "center", height: 48, paddingHorizontal: 18 },
  selectionIcon: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
});

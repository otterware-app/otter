import { useRunMailAction } from "@otter/extension-mail/client/hooks";
import { onUndoableAction, takeUndo } from "@otter/extension-mail/client/undo";
import { showNotice, useNotices } from "@otter/mobile/notices";
import { Text } from "@otter/ui-native/components/text";
import { useTheme } from "@otter/ui-native/theme";
import { useEffect } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MAIL_BAR_HEIGHT } from "./mail-bar.tsx";

export function MailNotices() {
  const run = useRunMailAction();
  const notices = useNotices();
  const insets = useSafeAreaInsets();
  const theme = useTheme();

  useEffect(() => {
    return onUndoableAction((_title, action, kind) => {
      if (!kind) return;
      const count = action.kind === "batch" ? action.actions.length : 1;
      showNotice({
        title: `${count === 1 ? "Conversation" : `${count} conversations`} ${kind === "archive" ? "archived" : "trashed"}`,
        tone: "success",
        timeout: 6000,
        action: {
          label: "Undo",
          run: () => {
            if (!takeUndo(action)) return;
            void run(action, true).then(
              () => showNotice({ title: "Undone", tone: "success" }),
              () => showNotice({ title: "Couldn't undo", tone: "error" }),
            );
          },
        },
      });
    });
  }, [run]);

  return (
    <View
      pointerEvents="box-none"
      style={[styles.notices, { bottom: insets.bottom + MAIL_BAR_HEIGHT + 16 }]}
    >
      {notices.map((notice) => (
        <Pressable
          key={notice.id}
          accessible={!notice.action}
          accessibilityLiveRegion="polite"
          onPress={notice.close}
          style={[
            styles.notice,
            { backgroundColor: theme.colors.surfaceRaised, borderColor: theme.colors.border },
          ]}
        >
          <Text size="md" numberOfLines={2} style={{ flex: 1 }}>
            {notice.body ? `${notice.title} · ${notice.body}` : notice.title}
          </Text>
          {notice.action ? (
            <Pressable
              accessibilityRole="button"
              hitSlop={12}
              onPress={() => {
                notice.action?.run();
                notice.close();
              }}
            >
              <Text size="lg" weight="semibold">
                {notice.action.label}
              </Text>
            </Pressable>
          ) : null}
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  notices: { position: "absolute", left: 16, right: 16, gap: 8 },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 16,
    borderRadius: 18,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
  },
});

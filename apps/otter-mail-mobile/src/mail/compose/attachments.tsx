import { mailApi } from "@otter/client/mail/api";
import type { ComposeAttachment } from "@otter/client/mail/types";
import { Icon } from "@otter/ui-native/components/icon";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { useTheme } from "@otter/ui-native/theme";
import { Pressable, StyleSheet, View } from "react-native";

import { mailFailure } from "../mail-actions.tsx";
import type { AttachmentSource } from "./pick-attachments.ts";

export function Attachments({
  files,
  busy,
  picking,
  addFiles,
  remove,
}: {
  files: ComposeAttachment[];
  busy: boolean;
  picking: boolean;
  addFiles: (source: AttachmentSource) => void;
  remove: (file: ComposeAttachment) => void;
}) {
  const theme = useTheme();
  return (
    <>
      {files.length > 0 && (
        <View style={styles.attachments}>
          {files.map((file, index) => (
            <View
              key={file.key ?? index}
              style={[styles.file, { backgroundColor: theme.colors.card }]}
            >
              <Pressable
                accessibilityRole="button"
                style={styles.fileName}
                disabled={busy}
                onPress={() => void mailApi.openComposeAttachment(file).catch(mailFailure)}
              >
                <Icon name="paperclip" size={14} />
                <Text size="sm" numberOfLines={1} style={{ flexShrink: 1 }}>
                  {file.name}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove ${file.name}`}
                disabled={busy}
                onPress={() => remove(file)}
                style={styles.remove}
              >
                <Icon name="xmark" size={12} />
              </Pressable>
            </View>
          ))}
        </View>
      )}
      <View style={styles.attachmentActions}>
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          style={styles.attachmentAction}
          onPress={() => void addFiles("files")}
        >
          <Icon name="paperclip" size={17} />
          <Text size="md">Files</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          style={styles.attachmentAction}
          onPress={() => void addFiles("photos")}
        >
          <Icon name="photo" size={15} />
          <Text size="md">Photos</Text>
        </Pressable>
        {picking && <Spinner />}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  attachmentActions: { flexDirection: "row", alignItems: "center", gap: 20, marginTop: -4 },
  attachmentAction: { flexDirection: "row", alignItems: "center", gap: 9, paddingVertical: 10 },
  attachments: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  file: {
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 10,
    borderRadius: 9,
  },
  fileName: { flexShrink: 1, flexDirection: "row", alignItems: "center", gap: 7, minHeight: 44 },
  remove: { width: 44, height: 44, justifyContent: "center", alignItems: "center" },
});

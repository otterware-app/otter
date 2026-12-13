import { mailApi } from "@otter/client/mail/api";
import type { MessageDetail } from "@otter/client/mail/types";
import { native } from "@otter/mobile/native";
import { Icon, type IconName } from "@otter/ui-native/components/icon";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { useTheme } from "@otter/ui-native/theme";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { mailFailure } from "../mail-actions.tsx";
import { useScreenAction } from "../use-screen-action.ts";
import { messageParts, visibleFiles } from "./message-parts.ts";

type Parts = ReturnType<typeof messageParts>;

export function useMessageFiles(
  accountId: string,
  messageId: string,
  body: MessageDetail | null | undefined,
) {
  const parts = useMemo(() => (body ? messageParts(body) : undefined), [body]);
  const inline = parts?.inline ?? [];
  const { data: images } = useQuery({
    queryKey: ["mobile:inlineImages", accountId, messageId, inline],
    enabled: inline.length > 0,
    queryFn: async () => {
      const loaded = await Promise.allSettled(
        inline.map(async ({ file: { id, mimeType }, cid }) => {
          const { base64 } = await mailApi.getAttachmentData({
            accountId,
            messageId,
            attachmentId: id,
          });
          return [cid, `data:${mimeType};base64,${base64}`] as const;
        }),
      );
      return Object.fromEntries(
        loaded.flatMap((entry) => (entry.status === "fulfilled" ? [entry.value] : [])),
      );
    },
    staleTime: 5 * 60_000,
  });
  return { images, files: parts ? visibleFiles(parts, images) : [] };
}

export function MessageFiles({
  accountId,
  messageId,
  files,
}: {
  accountId: string;
  messageId: string;
  files: Parts["files"];
}) {
  const theme = useTheme();
  const { busy, run } = useScreenAction();
  function attachmentFile(file: MessageDetail["attachments"][number], share: boolean) {
    void run(file.id, async () => {
      const request = { accountId, messageId, attachmentId: file.id, filename: file.filename };
      if (share) await mailApi.getAttachment({ ...request, mimeType: file.mimeType });
      else await mailApi.openAttachment(request);
    }).catch(mailFailure);
  }
  return (
    <View style={styles.files}>
      {files.map((file) => (
        <Pressable
          key={file.id}
          accessibilityRole="button"
          accessibilityLabel={file.filename}
          disabled={busy !== null}
          accessibilityHint="Opens preview. Touch and hold to share."
          accessibilityActions={[{ name: "share", label: "Share attachment" }]}
          onAccessibilityAction={() => void attachmentFile(file, true)}
          onLongPress={() => void attachmentFile(file, true)}
          onPress={() => void attachmentFile(file, false)}
          style={[styles.file, { borderColor: theme.colors.border }]}
        >
          <View style={styles.fileIcon}>
            {busy === file.id ? (
              <Spinner />
            ) : (
              <Icon name={fileSymbol(file.mimeType)} size={18} color="mutedForeground" />
            )}
          </View>
          <View style={styles.fileText}>
            <Text size="md" weight="medium" numberOfLines={1}>
              {file.filename}
            </Text>
            <Text size="xs" color="mutedForeground">
              {native.formatByteCount(file.size)}
            </Text>
          </View>
        </Pressable>
      ))}
    </View>
  );
}
function fileSymbol(mimeType: string): IconName {
  if (mimeType.startsWith("image/")) return "photo";
  if (mimeType === "application/pdf") return "doc.richtext";
  if (mimeType === "text/calendar") return "calendar";
  if (mimeType === "text/csv") return "tablecells";
  return "doc";
}

const styles = StyleSheet.create({
  files: { flexDirection: "row", flexWrap: "wrap", gap: 7, marginTop: 17, marginHorizontal: 20 },
  file: {
    maxWidth: 240,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 6,
    paddingRight: 14,
    borderRadius: 12,
    borderWidth: 1,
  },
  fileIcon: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  fileText: { flexShrink: 1, gap: 1 },
});

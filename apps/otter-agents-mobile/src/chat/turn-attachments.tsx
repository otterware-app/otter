import { formatAttachmentSize } from "@otter/client/agents/chat-attachments";
import type { ChatSentAttachment, ChatTurn } from "@otter/contracts/chats";
import { Icon } from "@otter/ui-native/components/icon";
import { Text } from "@otter/ui-native/components/text";
import { useTheme } from "@otter/ui-native/theme";
import { useMappingHelper, useRecyclingState } from "@shopify/flash-list";
import { Image } from "expo-image";
import { Pressable, View } from "react-native";

import { ImageViewer } from "./image-viewer.tsx";

export function TurnAttachments({ turn }: { turn: ChatTurn }) {
  const theme = useTheme();
  const { getMappingKey } = useMappingHelper();
  const [viewing, setViewing] = useRecyclingState<ChatSentAttachment | null>(null, [turn.id]);
  const files = turn.attachments ?? [];
  const images = files.filter((file) => file.kind === "image");
  return (
    <View style={{ alignItems: "flex-end", gap: 6 }}>
      {images.length ? (
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            justifyContent: "flex-end",
            gap: 6,
            maxWidth: 214,
          }}
        >
          {images.map((file, index) => (
            <SentImage
              key={getMappingKey(`${turn.id}-image-${index}`, index)}
              file={file}
              onView={() => setViewing(file)}
            />
          ))}
        </View>
      ) : null}
      <ImageViewer image={viewing} onClose={() => setViewing(null)} />
      {files
        .filter((file) => file.kind !== "image")
        .map((file, index) => (
          <View
            key={getMappingKey(`${turn.id}-file-${index}`, index)}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: 14,
              backgroundColor: theme.colors.card,
            }}
          >
            <Icon name="doc" size={15} color="mutedForeground" />
            <View style={{ gap: 1 }}>
              <Text size="sm" weight="medium" numberOfLines={1}>
                {file.name}
              </Text>
              <Text size="xs" color="mutedForeground">
                {formatAttachmentSize(file.size)}
              </Text>
            </View>
          </View>
        ))}
    </View>
  );
}

/**
 * A sent image as its message kept it, which opens bigger; its name where the picture is gone,
 * which still opens where this device has the image whole.
 */
function SentImage({ file, onView }: { file: ChatSentAttachment; onView: () => void }) {
  const theme = useTheme();
  const [failed, setFailed] = useRecyclingState(false, [file.thumb]);
  const shown = file.thumb && !failed;
  const tile = {
    width: 104,
    height: 104,
    borderRadius: 14,
    overflow: "hidden",
    backgroundColor: theme.colors.card,
    alignItems: "center",
    justifyContent: "center",
  } as const;
  const named = (
    <>
      <Icon name="photo" color="mutedForeground" />
      <Text size="2xs" color="mutedForeground" numberOfLines={1}>
        {file.name}
      </Text>
    </>
  );
  if (!shown && !file.id)
    return (
      <View accessible accessibilityLabel={file.name} style={[tile, { gap: 4, padding: 8 }]}>
        {named}
      </View>
    );
  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={file.name}
      accessibilityHint="Opens the image"
      onPress={onView}
      style={shown ? tile : [tile, { gap: 4, padding: 8 }]}
    >
      {shown ? (
        <Image
          source={{ uri: file.thumb }}
          style={{ width: 104, height: 104 }}
          contentFit="cover"
          onError={() => setFailed(true)}
        />
      ) : (
        named
      )}
    </Pressable>
  );
}

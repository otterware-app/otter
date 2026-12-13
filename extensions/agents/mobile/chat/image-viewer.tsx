import type { ChatSentAttachment } from "@otter/contracts/chats";
import { sentImageSource } from "../../client/chat-attachments.ts";
import { Button } from "@otter/ui-native/components/button";
import { Text } from "@otter/ui-native/components/text";
import { useTheme } from "@otter/ui-native/theme";
import { Image } from "expo-image";
import { useEffect, useState } from "react";
import { Modal, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/** An image a message sent, over the whole screen, to pinch closer: whole where this device sent it. */
export function ImageViewer({
  image,
  onClose,
}: {
  image: ChatSentAttachment | null;
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [source, setSource] = useState<{ for: ChatSentAttachment; uri?: string } | null>(null);
  useEffect(() => {
    if (!image) return;
    let current = true;
    void sentImageSource(image).then((uri) => {
      if (current) setSource({ for: image, uri });
    });
    return () => {
      current = false;
    };
  }, [image]);
  const [failed, setFailed] = useState<{
    for: ChatSentAttachment | null;
    whole: boolean;
    thumb: boolean;
  }>({ for: null, whole: false, thumb: false });
  const currentFailed = failed.for === image ? failed : { for: image, whole: false, thumb: false };
  const resolved = source?.for === image;
  const whole = resolved ? source.uri : undefined;
  // The thumbnail shows until the whole image loads, and stays if it can't; fail over at most once.
  const useWhole = Boolean(whole && !currentFailed.whole && whole !== image?.thumb);
  const useThumb = Boolean(!useWhole && image?.thumb && !currentFailed.thumb);
  const uri = useWhole ? whole : useThumb ? image?.thumb : undefined;
  const unavailable = Boolean(image && !uri && (resolved || !image.id || currentFailed.thumb));
  return (
    <Modal
      visible={image !== null}
      animationType="fade"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <View style={{ flex: 1, backgroundColor: theme.colors.canvas }}>
        <View
          style={{
            paddingTop: insets.top + 8,
            paddingHorizontal: 16,
            paddingBottom: 8,
            flexDirection: "row",
            alignItems: "center",
          }}
        >
          <Text
            size="lg"
            weight="semibold"
            accessibilityRole="header"
            numberOfLines={1}
            style={{ position: "absolute", left: 96, right: 96, bottom: 18, textAlign: "center" }}
          >
            {image?.name}
          </Text>
          <Button title="Done" variant="glass" onPress={onClose} />
        </View>
        {unavailable ? (
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
            <Text color="mutedForeground" style={{ textAlign: "center" }}>
              Image unavailable
            </Text>
          </View>
        ) : (
          <ScrollView
            maximumZoomScale={4}
            centerContent
            contentContainerStyle={{ flexGrow: 1, paddingBottom: insets.bottom }}
          >
            {uri ? (
              <Image
                source={{ uri }}
                placeholder={
                  useWhole && image?.thumb && !currentFailed.thumb
                    ? { uri: image.thumb }
                    : undefined
                }
                placeholderContentFit="contain"
                // Pinching in shows the image's own pixels, not a screen-sized copy.
                allowDownscaling={false}
                onError={() =>
                  setFailed({
                    for: image,
                    whole: currentFailed.whole || useWhole,
                    thumb: currentFailed.thumb || !useWhole,
                  })
                }
                contentFit="contain"
                accessibilityLabel={image?.name}
                style={{ flex: 1, minHeight: 300 }}
              />
            ) : null}
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

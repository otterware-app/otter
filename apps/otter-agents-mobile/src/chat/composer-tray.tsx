import { MAX_ATTACHMENTS } from "@otter/client/agents/chat-attachments";
import { Glass } from "@otter/ui-native/components/glass";
import { Icon, type IconName } from "@otter/ui-native/components/icon";
import { Text } from "@otter/ui-native/components/text";
import { haptics } from "@otter/ui-native/haptics";
import { alpha, useTheme } from "@otter/ui-native/theme";
import * as Clipboard from "expo-clipboard";
import { useFocusEffect } from "expo-router";
import { use, useCallback, useState } from "react";
import { AppState, Pressable, View } from "react-native";
import Animated, { SlideInDown } from "react-native-reanimated";

import {
  pastedImage,
  cameraAvailable,
  pickDocuments,
  pickPhotos,
  takePhoto,
} from "./attachment-files.ts";
import type { ChatAgent } from "./chat-agent.ts";
import { COMPOSER_GAP, ComposerPanelContext } from "./composer-panel.ts";
import type { ComposerFiles } from "./use-composer-files.ts";

function useClipboardImage() {
  const [canPaste, setCanPaste] = useState(false);
  useFocusEffect(
    useCallback(() => {
      let latest = 0;
      const check = () => {
        const request = ++latest;
        const finish = (available: boolean) => {
          if (request === latest) setCanPaste(available);
        };
        // Ask whether the clipboard holds an image. Reading it would ask for paste permission.
        void Clipboard.hasImageAsync().then(finish, () => finish(false));
      };
      check();
      const subscription = AppState.addEventListener("change", (state) => {
        if (state === "active") check();
      });
      return () => {
        latest++;
        subscription.remove();
      };
    }, []),
  );
  return canPaste;
}

export function ComposerTray({
  agent,
  files,
  onSkills,
  onModel,
}: {
  agent: ChatAgent;
  files: ComposerFiles;
  onSkills?: () => void;
  onModel?: () => void;
}) {
  const theme = useTheme();
  const canPaste = useClipboardImage();
  const { setHeight: setPanelHeight } = use(ComposerPanelContext);
  const { attach } = files;
  return (
    <Animated.View
      entering={SlideInDown.duration(180)}
      onLayout={(event) => setPanelHeight(event.nativeEvent.layout.height + COMPOSER_GAP)}
    >
      <Glass
        shape={{ radius: 32 }}
        style={{ position: "absolute", top: 1, left: 6, right: 6, bottom: 0 }}
      />
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          paddingHorizontal: 18,
          paddingVertical: 14,
          rowGap: 14,
        }}
      >
        {agent.usable ? (
          <>
            <Tile
              title="Photos"
              icon="photo.on.rectangle.angled"
              tint={theme.colors.primary}
              onPress={attach(() => pickPhotos(MAX_ATTACHMENTS - files.count))}
            />
            {cameraAvailable ? (
              <Tile
                title="Camera"
                icon="camera.fill"
                tint={theme.colors.foreground}
                onPress={attach(takePhoto)}
              />
            ) : null}
            <Tile
              title="Document"
              icon="doc.fill"
              tint={theme.colors.infoForeground}
              onPress={attach(pickDocuments)}
            />
            {canPaste ? (
              <Tile
                title="Paste"
                icon="doc.on.clipboard.fill"
                tint={theme.colors.questionForeground}
                onPress={attach(pastedImage)}
              />
            ) : null}
          </>
        ) : null}
        {onSkills ? (
          <Tile
            title="Skills"
            icon="wand.and.sparkles"
            tint={theme.colors.warning}
            onPress={onSkills}
          />
        ) : null}
        {onModel ? (
          <Tile
            title={agent.blank ? "Agent" : "Model"}
            icon={agent.blank ? "person.crop.circle.fill" : "cpu"}
            tint={theme.colors.primary}
            onPress={onModel}
          />
        ) : null}
      </View>
    </Animated.View>
  );
}

function Tile({
  title,
  icon,
  tint,
  onPress,
}: {
  title: string;
  icon: IconName;
  tint: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      onPress={() => {
        haptics.tap();
        onPress();
      }}
      style={{ width: "25%", alignItems: "center", gap: 7 }}
    >
      <View
        style={{
          width: 60,
          height: 60,
          borderRadius: 30,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: alpha(theme.colors.primary, theme.scheme === "dark" ? 0.38 : 0.16),
          borderWidth: 0.5,
          borderColor: alpha(theme.colors.border, 0.7),
        }}
      >
        <Icon name={icon} size={24} tint={tint} />
      </View>
      <Text size="body">{title}</Text>
    </Pressable>
  );
}

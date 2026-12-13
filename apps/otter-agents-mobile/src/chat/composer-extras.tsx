import type { Skill } from "@otter/client/agents/api";
import { attachmentDetail, type DraftAttachment } from "@otter/client/agents/chat-attachments";
import type { Citation } from "@otter/client/agents/chat-cite";
import { detachMail, type AttachedMail } from "@otter/client/agents/chat-mail";
import { cancelQueuedEdit, setCitations } from "@otter/client/agents/chat-store";
import { Glass } from "@otter/ui-native/components/glass";
import { Icon, type IconName } from "@otter/ui-native/components/icon";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { Image } from "expo-image";
import type { ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";
import Animated, { SlideInDown, SlideOutDown } from "react-native-reanimated";

import type { ComposerFiles } from "./use-composer-files.ts";

const mailIcon = (mail: AttachedMail): IconName =>
  mail.kind === "quote" ? "text.quote" : mail.kind === "draft" ? "square.and.pencil" : "envelope";

export function ComposerExtras({
  chatId,
  agentName,
  attachments,
  clearSkill,
}: {
  chatId: string;
  agentName: string;
  attachments: {
    editing: boolean;
    citations: Citation[];
    files: ComposerFiles;
    mail: AttachedMail | null;
    skill: Skill | null;
  };
  clearSkill: () => void;
}) {
  const { editing, citations, files, mail, skill } = attachments;
  if (!editing && !citations.length && !files.count && !mail && !skill) return null;
  return (
    <Animated.View entering={SlideInDown.duration(180)} exiting={SlideOutDown.duration(160)}>
      <Glass shape={{ radius: 20 }} style={{ padding: 10, gap: 8 }}>
        {editing ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="pencil" size={13} color="mutedForeground" />
            <Text size="body" weight="medium" color="mutedForeground" style={{ flex: 1 }}>
              Editing a queued message
            </Text>
            <Pressable
              accessibilityRole="button"
              hitSlop={10}
              onPress={() => cancelQueuedEdit(chatId)}
            >
              <Text size="body" weight="semibold">
                Cancel
              </Text>
            </Pressable>
          </View>
        ) : null}
        {citations.map((quote) => (
          <View key={quote.id} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <QuotedReply text={quote.text} from={quote.source ?? agentName} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Remove reply"
              onPress={() => setCitations(chatId, (list) => list.filter((c) => c.id !== quote.id))}
              style={{
                width: 32,
                height: 32,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Icon name="xmark" size={15} weight="medium" color="mutedForeground" />
            </Pressable>
          </View>
        ))}
        {files.count > 0 ? (
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="handled"
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 9 }}
          >
            {files.items.map((item) => (
              <AttachmentTile key={item.key} item={item} onRemove={() => files.remove(item.key)} />
            ))}
          </ScrollView>
        ) : null}
        {mail || skill ? (
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="handled"
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 6 }}
          >
            {mail ? (
              <Chip icon={mailIcon(mail)} text={mail.name} onRemove={() => detachMail(chatId)} />
            ) : null}
            {skill ? (
              <Chip
                icon="wrench.and.screwdriver"
                text={`/${skill.name}`}
                mono
                onRemove={clearSkill}
              />
            ) : null}
          </ScrollView>
        ) : null}
      </Glass>
    </Animated.View>
  );
}

/** A message quoted in what you send: the accent's bar, who said it, and the start of it (Transcript.swift's `QuotedReply`). */
function QuotedReply({ text, from }: { text: string; from: string }) {
  const theme = useTheme();
  return (
    <View
      style={{
        flex: 1,
        borderRadius: 8,
        overflow: "hidden",
        backgroundColor: alpha(theme.colors.foreground, 0.06),
        borderLeftWidth: 4,
        borderLeftColor: theme.colors.primary,
        paddingLeft: 10,
        paddingRight: 8,
        paddingVertical: 6,
        gap: 2,
      }}
    >
      <Text size="body" weight="semibold" color="primary">
        {from}
      </Text>
      <Text size="sm" color="mutedForeground" numberOfLines={2}>
        {text.replaceAll("\n", " ")}
      </Text>
    </View>
  );
}

function Chip({
  icon,
  text,
  mono = false,
  onRemove,
}: {
  icon: IconName;
  text: string;
  mono?: boolean;
  onRemove: () => void;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        height: 30,
        maxWidth: 240,
        paddingLeft: 10,
        paddingRight: 4,
        gap: 6,
        flexDirection: "row",
        alignItems: "center",
        borderRadius: theme.radius.pill,
        backgroundColor: alpha(theme.colors.foreground, 0.07),
      }}
    >
      <Icon name={icon} size={12} color="mutedForeground" />
      <Text
        size="body"
        weight={mono ? "medium" : "regular"}
        numberOfLines={1}
        style={[{ flexShrink: 1 }, mono && { fontFamily: theme.fonts.mono }]}
      >
        {text.replaceAll("\n", " ")}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Remove ${text}`}
        onPress={onRemove}
        hitSlop={8}
        style={{ width: 20, height: 24, alignItems: "center", justifyContent: "center" }}
      >
        <Icon name="xmark" size={9} weight="bold" color="mutedForeground" />
      </Pressable>
    </View>
  );
}

function AttachmentTile({ item, onRemove }: { item: DraftAttachment; onRemove: () => void }) {
  const theme = useTheme();
  const black = theme.scheme === "dark" ? theme.colors.canvas : theme.colors.foreground;
  const white = theme.scheme === "dark" ? theme.colors.foreground : theme.colors.canvas;
  let body: ReactNode;
  if (item.previewUrl) {
    body = <Image source={{ uri: item.previewUrl }} contentFit="cover" style={{ flex: 1 }} />;
  } else {
    body = (
      <View
        style={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          gap: 4,
          backgroundColor: alpha(theme.colors.foreground, 0.07),
        }}
      >
        <Icon name="doc" size={20} color="mutedForeground" />
        <Text size="2xs" numberOfLines={1} style={{ paddingHorizontal: 6 }}>
          {item.name}
        </Text>
      </View>
    );
  }
  return (
    <View
      accessible
      accessibilityLabel={`${item.name}, ${attachmentDetail(item)}`}
      style={{
        width: 72,
        height: 72,
        borderRadius: 16,
        overflow: "hidden",
        borderCurve: "continuous",
      }}
    >
      {body}
      {item.staged ? null : (
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: alpha(black, 0.25),
          }}
        >
          <Spinner />
        </View>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Remove ${item.name}`}
        onPress={onRemove}
        style={{
          position: "absolute",
          top: 4,
          right: 4,
          width: 22,
          height: 22,
          borderRadius: 11,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: alpha(black, 0.55),
        }}
      >
        <Icon name="xmark" size={9} weight="bold" tint={white} />
      </Pressable>
    </View>
  );
}

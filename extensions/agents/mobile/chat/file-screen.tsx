import { useChatProvider } from "../../client/agent-providers.ts";
import { chatDetails } from "../../client/chat-details.ts";
import { chatFileProblem, fileTabTitle, useChatFile } from "../../client/chat-files.ts";
import { fileLinkLine, isChatFileLink } from "../../client/chat-links.ts";
import { loadChat, useChats } from "../../client/chat-store.ts";
import { attachmentPreview, bytesOfBase64, decodeText } from "@otter/client/file-preview";
import { host } from "@otter/client/host";
import { formatBytes } from "@otter/extension-mail/client/format";
import { userFiles } from "@otter/mobile/user-files";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { Icon } from "@otter/ui-native/components/icon";
import { Markdown } from "@otter/ui-native/components/markdown";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { alpha, useTheme } from "@otter/ui-native/theme";
import * as Clipboard from "expo-clipboard";
import { Image } from "expo-image";
import { Stack, router, useLocalSearchParams } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SourceText } from "@otter/otter-agents-mobile/extension-kit/files/source-text";

const WRAP_KEY = "file:wrap";

const readWrap = () => {
  try {
    return host().storage.get(WRAP_KEY) !== "false";
  } catch {
    return true;
  }
};

/** A file from where the agent runs (FileScreen.swift): text with line numbers, Markdown as it reads, anything else in Quick Look. */
export function FileScreen() {
  const theme = useTheme();
  const { id, path = "" } = useLocalSearchParams<{ id: string; path?: string }>();
  const convo = useChats((s) => s.conversations.find((c) => c.id === id));
  const chatAgent = useChatProvider(convo);
  const agentName = convo ? chatDetails(convo, chatAgent).agentName : null;
  const loaded = convo?.loaded ?? true;
  const file = useChatFile(convo, path);
  const [source, setSource] = useState(false);
  const [wrap, setWrap] = useState(readWrap);

  useEffect(() => {
    if (!loaded) void loadChat(id);
  }, [id, loaded]);

  const shown = useMemo(() => {
    if (!file.data) return null;
    const bytes = bytesOfBase64(file.data.data);
    const preview = attachmentPreview(file.data.name, file.data.mimeType);
    let text: { text: string; truncated: boolean } | null = null;
    if (preview && !["pdf", "image", "video", "audio"].includes(preview.kind)) {
      try {
        text = decodeText(bytes);
      } catch {
        text = null;
      }
    }
    return { name: file.data.name, bytes, kind: preview?.kind ?? null, text };
  }, [file.data]);

  const opened = useRef(false);
  useEffect(() => {
    if (!shown || shown.text || shown.kind === "image" || opened.current) return;
    opened.current = true;
    void userFiles.open(shown.name, shown.bytes);
  }, [shown]);

  const name = shown?.name ?? fileTabTitle(path).replace(/:\d+(?:-\d+)?$/, "");
  const markdown = shown?.kind === "markdown" && shown.text;

  const changeWrap = (next: boolean) => {
    setWrap(next);
    try {
      host().storage.set(WRAP_KEY, String(next));
    } catch {
      // Without storage it wraps each time.
    }
  };

  const openLink = (href: string) => {
    if (/^https?:/i.test(href)) void WebBrowser.openBrowserAsync(href);
    else if (isChatFileLink(href))
      router.push({ pathname: "/agents/[id]/file", params: { id, path: href } });
  };

  return (
    <>
      <Stack.Screen options={{ title: name }} />
      <Stack.Title asChild>
        <FileTitle name={name} agent={agentName} />
      </Stack.Title>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel="File actions">
          {shown?.text && markdown ? (
            <Stack.Toolbar.Menu inline title="View">
              <Stack.Toolbar.MenuAction
                icon="doc.richtext"
                isOn={!source}
                onPress={() => setSource(false)}
              >
                Preview
              </Stack.Toolbar.MenuAction>
              <Stack.Toolbar.MenuAction
                icon="chevron.left.forwardslash.chevron.right"
                isOn={source}
                onPress={() => setSource(true)}
              >
                Source
              </Stack.Toolbar.MenuAction>
            </Stack.Toolbar.Menu>
          ) : null}
          {shown?.text && (!markdown || source) ? (
            <Stack.Toolbar.MenuAction
              icon="text.word.spacing"
              isOn={wrap}
              onPress={() => changeWrap(!wrap)}
            >
              Word wrap
            </Stack.Toolbar.MenuAction>
          ) : null}
          {shown?.text ? (
            <Stack.Toolbar.MenuAction
              icon="doc.on.doc"
              onPress={() => void Clipboard.setStringAsync(shown.text?.text ?? "")}
            >
              {shown.text.truncated ? "Copy preview" : "Copy contents"}
            </Stack.Toolbar.MenuAction>
          ) : null}
          <Stack.Toolbar.MenuAction icon="link" onPress={() => void Clipboard.setStringAsync(path)}>
            Copy path
          </Stack.Toolbar.MenuAction>
          {shown ? (
            <Stack.Toolbar.MenuAction
              icon="square.and.arrow.up"
              onPress={() => void userFiles.save(shown.name, shown.bytes)}
            >
              Save or share
            </Stack.Toolbar.MenuAction>
          ) : null}
          <Stack.Toolbar.Menu inline>
            <Stack.Toolbar.MenuAction icon="arrow.clockwise" onPress={() => void file.refetch()}>
              Refresh
            </Stack.Toolbar.MenuAction>
          </Stack.Toolbar.Menu>
        </Stack.Toolbar.Menu>
      </Stack.Toolbar>
      {shown ? (
        shown.text ? (
          <View style={{ flex: 1 }}>
            {shown.text.truncated ? (
              <View
                style={{
                  backgroundColor: theme.colors.card,
                  paddingHorizontal: 16,
                  paddingVertical: 8,
                }}
              >
                <Text size="body" color="mutedForeground">
                  Partial file. Preview limited to the first 1 MB.
                </Text>
              </View>
            ) : null}
            {markdown && !source ? (
              <ScrollView
                contentInsetAdjustmentBehavior="automatic"
                contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 12 }}
              >
                <Markdown markdown={shown.text.text} onLink={openLink} />
              </ScrollView>
            ) : (
              <SourceText text={shown.text.text} wrap={wrap} line={fileLinkLine(path)} />
            )}
          </View>
        ) : shown.kind === "image" ? (
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            maximumZoomScale={4}
            centerContent
            contentContainerStyle={{ flexGrow: 1 }}
          >
            <Image
              source={{ uri: `data:${file.data?.mimeType};base64,${file.data?.data}` }}
              contentFit="contain"
              accessibilityLabel={shown.name}
              style={{ flex: 1, minHeight: 300 }}
            />
          </ScrollView>
        ) : (
          <Document
            name={shown.name}
            size={shown.bytes.length}
            onOpen={() => void userFiles.open(shown.name, shown.bytes)}
          />
        )
      ) : file.error ? (
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ flexGrow: 1, justifyContent: "center" }}
        >
          <EmptyState
            icon="doc.questionmark"
            title="Couldn't open this file"
            description={chatFileProblem(file.error, convo)}
          />
        </ScrollView>
      ) : (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <Spinner />
        </View>
      )}
    </>
  );
}

/** The file's name, and the agent whose file it is under it, as `.navigationSubtitle`. */
function FileTitle({ name, agent }: { name: string; agent: string | null }) {
  return (
    <View style={{ alignItems: "center" }} accessible accessibilityRole="header">
      <Text size="md" weight="semibold" numberOfLines={1}>
        {name}
      </Text>
      {agent ? (
        <Text size="xs" color="mutedForeground" numberOfLines={1}>
          {agent}
        </Text>
      ) : null}
    </View>
  );
}

/** A file that isn't text: a card that opens it in Quick Look. */
function Document({ name, size, onOpen }: { name: string; size: number; onOpen: () => void }) {
  const theme = useTheme();
  const extension = name.includes(".") ? (name.split(".").pop() ?? "").toUpperCase() : "";
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
      <Pressable
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={name}
        style={({ pressed }) => ({
          width: 280,
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          padding: 12,
          backgroundColor: theme.colors.card,
          borderRadius: theme.radius.xl,
          borderWidth: 1,
          borderColor: theme.colors.border,
          opacity: pressed ? 0.5 : 1,
        })}
      >
        <View
          style={{
            width: 40,
            height: 48,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: theme.radius.lg,
            backgroundColor: alpha(theme.colors.foreground, 0.07),
          }}
        >
          <Icon name="doc" size={20} color="mutedForeground" />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text size="md" weight="medium" numberOfLines={1}>
            {name}
          </Text>
          <Text size="body" color="mutedForeground">
            {[extension, formatBytes(size)].filter(Boolean).join(" · ")}
          </Text>
        </View>
        <Icon name="chevron.right" size={13} weight="semibold" color="faintForeground" />
      </Pressable>
    </View>
  );
}

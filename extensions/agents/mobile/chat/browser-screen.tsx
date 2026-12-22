import { keyInput, tapInput, type PageDialog } from "../../client/agent-browser.ts";
import { loadChat, useChats, watchChat } from "../../client/chat-store.ts";
import { hostOf } from "@otter/client/web-address";
import { browserFile } from "@otter/mobile/browser-files";
import { Button, IconButton } from "@otter/ui-native/components/button";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { haptics } from "@otter/ui-native/haptics";
import { typeStyle, useTheme } from "@otter/ui-native/theme";
import * as Clipboard from "expo-clipboard";
import * as DocumentPicker from "expo-document-picker";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
  type RefObject,
} from "react";
import { Alert, KeyboardAvoidingView, StyleSheet, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BrowserPage, type BrowserPageHandle, type PageInput } from "./browser-page.tsx";
import { useBrowserSession } from "./browser-session.ts";
import { useBrowserSource, useBrowserVisible } from "./browser-source.ts";

function pageUrl(input: string) {
  const text = input.trim();
  if (!text) return null;
  const local = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::|\/|$)/i.test(text);
  const candidate = /^[a-z][\w+.-]*:\/\//i.test(text)
    ? text
    : `${local ? "http" : "https"}://${text}`;
  const url = URL.parse(candidate);
  return url && (url.protocol === "https:" || url.protocol === "http:") ? url.href : null;
}

type Session = ReturnType<typeof useBrowserSession>;

function useFieldStyle() {
  const theme = useTheme();
  return [
    typeStyle(theme, "base"),
    {
      backgroundColor: theme.colors.input,
      borderColor: theme.colors.border,
      borderWidth: 1,
      color: theme.colors.foreground,
      paddingHorizontal: 12,
    },
  ];
}

function sendPageInput(session: Session, event: PageInput) {
  switch (event.type) {
    case "tap":
      return session.send(tapInput({ x: event.x, y: event.y }, event.clickCount));
    case "wheel":
      return session.wheel(event);
    case "key":
      return session.send(keyInput(event.key));
    case "text":
      return session.send([event]);
  }
}

async function pickFiles(multiple: boolean) {
  const result = await DocumentPicker.getDocumentAsync({ multiple, copyToCacheDirectory: true });
  return result.canceled ? [] : result.assets.map(browserFile);
}

export function BrowserScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { provider, sessionId, activity, browsing, demo, label } = useBrowserSource(id);
  const visible = useBrowserVisible();
  const [address, setAddress] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const addressInput = useRef<ComponentRef<typeof TextInput>>(null);
  const canvas = useRef<BrowserPageHandle>(null);
  const session = useBrowserSession(provider, sessionId, activity, browsing, visible, demo, canvas);
  const controlling = session.control === "held" && visible;
  const live = session.status === "live";
  const ready = live && controlling;
  const { dialog, chooser } = session;

  const loaded = useChats((s) => s.conversations.find((c) => c.id === id)?.loaded);
  useEffect(() => {
    if (loaded === false) void loadChat(id);
  }, [id, loaded]);
  useFocusEffect(
    useCallback(() => {
      watchChat(id);
      return () => watchChat(null);
    }, [id]),
  );
  useEffect(() => {
    if (!ready) addressInput.current?.blur();
  }, [ready]);

  const choose = async (multiple: boolean) => {
    if (choosing) return;
    setChoosing(true);
    try {
      await session.choose(() => pickFiles(multiple));
    } finally {
      setChoosing(false);
    }
  };

  const typesInPage = ready && session.field && address === null && !dialog && !choosing;

  return (
    <KeyboardAvoidingView
      behavior="padding"
      style={{
        flex: 1,
        paddingTop: insets.top,
        paddingBottom: insets.bottom,
        backgroundColor: theme.colors.canvas,
      }}
    >
      <View style={styles.header}>
        <IconButton
          icon="xmark"
          label="Close browser"
          onPress={() => {
            if (router.canGoBack()) router.back();
            else router.replace({ pathname: "/agents/[id]", params: { id } });
          }}
        />
        <Text
          size="lg"
          weight="semibold"
          accessibilityRole="header"
          numberOfLines={1}
          style={styles.title}
        >
          {session.page ? hostOf(session.page) : "Browser"}
        </Text>
        <View style={{ width: 44 }} />
      </View>
      {session.tab ? (
        <>
          <AddressBar
            session={session}
            ready={ready}
            input={addressInput}
            address={address}
            onAddress={setAddress}
          />
          <ControlBar id={id} session={session} controlling={controlling} />
        </>
      ) : null}
      <View style={{ flex: 1 }}>
        <BrowserPage
          ref={canvas}
          style={{ flex: 1 }}
          controlling={ready}
          keyboard={typesInPage}
          demo={demo}
          accent={theme.colors.primary}
          pointer={session.pointer}
          typing={session.typing}
          onPageTouch={() => addressInput.current?.blur()}
          onPageInput={(event) => {
            if (ready) sendPageInput(session, event.nativeEvent);
          }}
          accessibilityElementsHidden={!live}
        />
        {live ? null : <NotLive session={session} label={label} />}
        <View style={styles.cards} pointerEvents="box-none">
          {controlling && chooser !== null ? (
            <BrowserCard>
              <Text size="base">
                {chooser ? "The page asks for files." : "The page asks for a file."}
              </Text>
              <View style={styles.actions}>
                <Button
                  title="Cancel"
                  size="sm"
                  variant="ghost"
                  onPress={() => void session.choose(async () => [])}
                />
                <Button
                  title={chooser ? "Choose files" : "Choose file"}
                  size="sm"
                  variant="secondary"
                  onPress={() => void choose(chooser)}
                />
              </View>
            </BrowserCard>
          ) : null}
          {dialog ? (
            <DialogCard dialog={dialog} controlling={controlling} answer={session.answer} />
          ) : null}
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

function AddressBar({
  session,
  ready,
  input,
  address,
  onAddress,
}: {
  session: Session;
  ready: boolean;
  input: RefObject<ComponentRef<typeof TextInput> | null>;
  address: string | null;
  onAddress: (address: string | null) => void;
}) {
  const theme = useTheme();
  const fieldStyle = useFieldStyle();
  const page = session.page ?? "";
  const shownAddress = address ?? page;

  const open = () => {
    const url = pageUrl(shownAddress);
    if (!url) {
      Alert.alert("Could not open this address", "Enter an http or https URL.");
      return;
    }
    session.go({ type: "navigate", url });
    input.current?.blur();
  };
  const paste = async () => {
    const text = await Clipboard.getStringAsync().catch(() => "");
    if (text) session.send([{ type: "text", text }]);
  };

  return (
    <View style={styles.address}>
      <IconButton
        icon="chevron.left"
        label="Back"
        variant="secondary"
        disabled={!ready}
        onPress={() => session.go({ type: "history", delta: -1 })}
      />
      <IconButton
        icon="chevron.right"
        label="Forward"
        variant="secondary"
        disabled={!ready}
        onPress={() => session.go({ type: "history", delta: 1 })}
      />
      <TextInput
        ref={input}
        value={shownAddress}
        onChangeText={onAddress}
        onFocus={() => onAddress(page)}
        onBlur={() => onAddress(null)}
        onSubmitEditing={open}
        accessibilityLabel="Address"
        placeholder="Enter a URL"
        placeholderTextColor={theme.colors.mutedForeground}
        editable={ready}
        selectTextOnFocus
        keyboardType="url"
        returnKeyType="go"
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        style={[fieldStyle, { flex: 1, height: 40, borderRadius: 20 }]}
      />
      <IconButton
        icon="arrow.clockwise"
        label="Reload page"
        variant="secondary"
        disabled={!ready}
        onPress={() => session.go({ type: "reload" })}
      />
      <IconButton
        icon="doc.on.clipboard"
        label="Paste into page"
        variant="secondary"
        disabled={!ready}
        onPress={() => void paste()}
      />
    </View>
  );
}

function controlLabel({ control, status }: Session, controlling: boolean, working: boolean) {
  if (controlling) return "You have control";
  if (control === "taking") return "Taking control…";
  if (status !== "live") return "Connecting…";
  return working ? "Agent has control" : "Watching";
}

type ControlBarProps = { id: string; session: Session; controlling: boolean };

function ControlBar({ id, session, controlling }: ControlBarProps) {
  const theme = useTheme();
  const working = useChats((s) => Boolean(s.runs[id]));
  return (
    <View style={[styles.control, { borderBottomColor: theme.colors.border }]}>
      <Text size="sm" color="mutedForeground">
        {controlLabel(session, controlling, working)}
      </Text>
      <Button
        title={controlling ? "Release control" : "Take control"}
        size="sm"
        variant="secondary"
        disabled={session.control === "taking"}
        onPress={() => {
          haptics.tap();
          if (controlling) session.release();
          else void session.take();
        }}
      />
    </View>
  );
}

function notLiveText({ status, problem }: Session, label: string) {
  if (status === "connecting") return "Connecting to browser…";
  if (status === "closed")
    return `${label}'s browser tab isn't open or couldn't be identified. It shows here when ${label} browses again.`;
  return problem;
}

function NotLive({ session, label }: { session: Session; label: string }) {
  const theme = useTheme();
  return (
    <View style={[styles.waiting, { backgroundColor: theme.colors.canvas }]}>
      {session.status === "connecting" ? <Spinner /> : null}
      <Text size="base" color="mutedForeground" style={{ textAlign: "center" }}>
        {notLiveText(session, label)}
      </Text>
      {session.status === "closed" || session.status === "failed" ? (
        <Button
          title={session.status === "closed" ? "Reconnect" : "Try again"}
          variant="secondary"
          onPress={session.reconnect}
        />
      ) : null}
    </View>
  );
}

function DialogCard({
  dialog,
  controlling,
  answer,
}: {
  dialog: PageDialog;
  controlling: boolean;
  answer: Session["answer"];
}) {
  const theme = useTheme();
  const fieldStyle = useFieldStyle();
  const [typed, setTyped] = useState<{ dialog: PageDialog; text: string } | null>(null);
  const response = (typed?.dialog === dialog ? typed.text : dialog.defaultPrompt) ?? "";
  const isPrompt = dialog.dialogType === "prompt";
  return (
    <BrowserCard>
      <Text size="base">{dialog.message || "The page is asking."}</Text>
      {controlling ? (
        <>
          {isPrompt ? (
            <TextInput
              accessibilityLabel="Dialog response"
              value={response}
              onChangeText={(text) => setTyped({ dialog, text })}
              style={[fieldStyle, { minHeight: 40, borderRadius: theme.radius.md }]}
            />
          ) : null}
          <View style={styles.actions}>
            <Button title="Dismiss" size="sm" variant="ghost" onPress={() => answer(false)} />
            <Button
              title="Accept"
              size="sm"
              variant="secondary"
              onPress={() => answer(true, isPrompt ? response : undefined)}
            />
          </View>
        </>
      ) : (
        <Text size="sm" color="mutedForeground">
          Take control to respond.
        </Text>
      )}
    </BrowserCard>
  );
}

function BrowserCard({ children }: { children: ReactNode }) {
  const theme = useTheme();
  return (
    <View
      style={{
        gap: 12,
        padding: 16,
        backgroundColor: theme.colors.card,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: theme.radius.lg,
      }}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 8,
    flexDirection: "row",
    alignItems: "center",
  },
  title: { textAlign: "center", flex: 1 },
  address: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingBottom: 8,
  },
  control: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  waiting: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
    paddingHorizontal: 24,
  },
  cards: { position: "absolute", left: 12, right: 12, top: 64, gap: 8 },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: 12 },
});

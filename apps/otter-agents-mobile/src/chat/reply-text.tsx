import { citationText } from "@otter/client/agents/chat-cite";
import { callUnsaid } from "@otter/client/agents/talk";
import { host } from "@otter/client/host";
import { bubbleColors } from "@otter/ui-native/components/bubble";
import { Icon } from "@otter/ui-native/components/icon";
import { SwipeToReply } from "@otter/ui-native/components/swipe-to-reply";
import { Text } from "@otter/ui-native/components/text";
import { haptics } from "@otter/ui-native/haptics";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { useRecyclingState } from "@shopify/flash-list";
import * as Clipboard from "expo-clipboard";
import { memo, use, useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { ChatMarkdown, ChatTextContext } from "./markdown.tsx";

function CopyButton({ text }: { text: string }) {
  const theme = useTheme();
  const [copied, setCopied] = useRecyclingState(false, [text]);
  const content = useRef<string | null>(null);
  useEffect(() => {
    content.current = text;
    return () => {
      content.current = null;
    };
  }, [text]);
  const copy = async () => {
    const didCopy = await Clipboard.setStringAsync(text).catch(() => false);
    if (content.current !== text) return;
    if (!didCopy) return host().notice({ tone: "error", title: "Couldn't copy the message" });
    setCopied(true);
    haptics.done();
  };
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied, setCopied]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={copied ? "Copied" : "Copy message"}
      hitSlop={6}
      onPress={copy}
      style={{
        width: 28,
        height: 28,
        borderRadius: theme.radius.full,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: alpha(bubbleColors(theme).incoming, 0.85),
      }}
    >
      <Icon name={copied ? "checkmark" : "doc.on.doc"} size={13} color="mutedForeground" />
    </Pressable>
  );
}

/**
 * A paragraph of the answer, on the page as in Claude's app; the last carries the time, Fork and
 * Copy under it.
 */
export const ReplyText = memo(function ReplyText({
  markdown,
  last,
  time,
  answer,
  onFork,
}: {
  markdown: string;
  last: boolean;
  time: string | undefined;
  answer: string;
  onFork?: () => void;
}) {
  const { quote } = use(ChatTextContext);
  const stamp = last ? time : undefined;
  return (
    <View style={{ alignSelf: "stretch", paddingHorizontal: 4, paddingBottom: last ? 0 : 8 }}>
      <SwipeToReply onReply={quote && (() => quote(citationText(markdown)))}>
        <ChatMarkdown markdown={markdown} />
      </SwipeToReply>
      {stamp ? <ReplyActions time={stamp} answer={answer} onFork={onFork} /> : null}
    </View>
  );
});

/** Under an answer: when it came, then Fork and Copy. */
function ReplyActions({
  time,
  answer,
  onFork,
}: {
  time: string;
  answer: string;
  onFork?: () => void;
}) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, marginTop: 4 }}>
      <Text size="2xs" color="mutedForeground" tabular style={{ marginRight: 4 }}>
        {time}
      </Text>
      {answer && onFork ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Fork from here"
          hitSlop={6}
          onPress={onFork}
          style={{ width: 28, height: 28, alignItems: "center", justifyContent: "center" }}
        >
          <Icon name="arrow.triangle.branch" size={13} color="mutedForeground" />
        </Pressable>
      ) : null}
      {answer ? <CopyButton text={answer} /> : null}
    </View>
  );
}

/**
 * What the voice is saying in a call, lit as it's said: the words it hasn't reached yet stay dim,
 * as Claude's voice mode does.
 */
export function SpokenWords({
  text,
  done,
  children,
}: {
  text: string;
  /** Its words have all come: once they're all said, it shows as any reply (children). */
  done: boolean;
  children: ReactNode;
}) {
  const [unsaid, setUnsaid] = useState(() => callUnsaid());
  useEffect(() => {
    const timer = setInterval(() => setUnsaid(callUnsaid()), 80);
    return () => clearInterval(timer);
  }, []);
  if (done && unsaid === 0) return children;
  // A word lights up once the voice has said all of it.
  const reached = Math.max(0, text.length - unsaid);
  const said = reached >= text.length ? text.length : text.lastIndexOf(" ", reached) + 1;
  return (
    <View style={{ alignSelf: "stretch", paddingHorizontal: 4 }}>
      <Text size="base" style={{ lineHeight: 23 }}>
        {text.slice(0, said)}
        <Text size="base" color="faintForeground" style={{ lineHeight: 23 }}>
          {text.slice(said)}
        </Text>
      </Text>
    </View>
  );
}

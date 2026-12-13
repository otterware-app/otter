import { citationText } from "@otter/client/agents/chat-cite";
import { clockText } from "@otter/client/agents/chat-time";
import { contextLabel, type MessageRow } from "@otter/client/agents/transcript";
import { compactionLabel } from "@otter/client/agents/work-log";
import { Bubble, bubbleColors } from "@otter/ui-native/components/bubble";
import { Icon, type IconName } from "@otter/ui-native/components/icon";
import { SwipeToReply } from "@otter/ui-native/components/swipe-to-reply";
import { Text } from "@otter/ui-native/components/text";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { useRecyclingState } from "@shopify/flash-list";
import { use } from "react";
import { View, useWindowDimensions, type LayoutChangeEvent } from "react-native";

import { ChatMarkdown, ChatTextContext } from "./markdown.tsx";
import { TurnAttachments } from "./turn-attachments.tsx";
import { Shimmer } from "./work-log.tsx";

/** WhatsApp's ticks: one when sent, two when the agent has it, in the accent once it answered. */
function Ticks({ answered }: { answered: number }) {
  const color = answered === 2 ? "primary" : "mutedForeground";
  return (
    <View
      accessible
      accessibilityLabel={answered === 2 ? "Answered" : answered === 1 ? "Received" : "Sent"}
      style={{ flexDirection: "row" }}
    >
      <Icon name="checkmark" size={10} weight="bold" color={color} />
      {answered > 0 ? (
        <Icon name="checkmark" size={10} weight="bold" color={color} style={{ marginLeft: -6 }} />
      ) : null}
    </View>
  );
}

/** The room a bubble's text keeps for the time over its last line, measured from the time as drawn. */
function useStampRoom(stamp: string | undefined) {
  const { fontScale } = useWindowDimensions();
  const [width, setWidth] = useRecyclingState(0, [stamp, fontScale]);
  const onLayout = (e: LayoutChangeEvent) => {
    if (stamp) setWidth(Math.ceil(e.nativeEvent.layout.width));
  };
  return { reserve: stamp ? width || stamp.length * 6 * fontScale : undefined, onLayout };
}

function endsInText(markdown: string) {
  return !/^\s*(```|~~~|\||>|!\[)/m.test(markdown.split("\n\n").at(-1) ?? "");
}

const CONTEXT_ICONS: Record<string, IconName> = {
  quote: "text.quote",
  draft: "square.and.pencil",
  sent: "paperplane",
};

/** One message of yours, in WhatsApp's bubble on the right: what it carried, the words, when, and whether the agent has it. */
export function UserTurn({
  row,
  answered,
  joinsAbove,
  joinsBelow,
}: {
  row: MessageRow;
  /** 0: sent; 1: the agent is on it; 2: it answered. */
  answered: number;
  joinsAbove: boolean;
  joinsBelow: boolean;
}) {
  const theme = useTheme();
  const { quote } = use(ChatTextContext);
  const { turn } = row;
  const steer =
    row.steered ?? (turn.intent === "steer" || turn.intent === "promoted" ? turn.intent : null);
  const hasWords = Boolean(turn.text || turn.skill || turn.citations?.length);
  const inlineStamp = Boolean(turn.text) && endsInText(turn.text);
  const time = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
      {steer ? (
        <View
          accessible
          accessibilityLabel="Steer"
          accessibilityHint={
            steer === "promoted"
              ? "Queued, then steered the active turn"
              : "Steered the active turn"
          }
          style={{ flexDirection: "row", alignItems: "center", gap: 2 }}
        >
          <Icon name="arrow.uturn.forward" size={10} color="mutedForeground" />
          <Text size="2xs" weight="medium" color="mutedForeground">
            Steer
          </Text>
        </View>
      ) : null}
      {turn.startedAt ? (
        <Text size="2xs" color="mutedForeground" tabular>
          {clockText(turn.startedAt)}
        </Text>
      ) : null}
      {turn.spoken ? (
        <View accessible accessibilityLabel="Said in a call">
          <Icon name="waveform" size={10} weight="semibold" color="mutedForeground" />
        </View>
      ) : (
        <Ticks answered={answered} />
      )}
    </View>
  );
  const stamp = turn.startedAt ? clockText(turn.startedAt) : "";
  const room = useStampRoom(
    inlineStamp ? `${steer ?? ""}${stamp}${turn.spoken ? "~" : "✓"}` : undefined,
  );
  return (
    <View style={{ gap: 6 }}>
      {row.compaction ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            alignSelf: "flex-start",
            gap: 6,
            paddingHorizontal: 4,
            minHeight: 24,
          }}
        >
          <Icon
            name="rectangle.compress.vertical"
            size={12}
            weight="medium"
            color={row.compaction.output ? "error" : "mutedForeground"}
          />
          <Text size="xs" color={row.compaction.output ? "error" : "mutedForeground"}>
            {compactionLabel(row.compaction.output, false)}
          </Text>
        </View>
      ) : null}
      {row.waiting ? (
        <View
          style={{
            alignSelf: "flex-start",
            height: 28,
            paddingHorizontal: 11,
            justifyContent: "center",
            borderRadius: theme.radius.full,
            backgroundColor: bubbleColors(theme).incoming,
          }}
        >
          <Shimmer active>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Icon
                name="rectangle.compress.vertical"
                size={12}
                weight="medium"
                color="mutedForeground"
              />
              <Text size="xs" weight="medium" color="mutedForeground">
                {compactionLabel(undefined, true)}
              </Text>
            </View>
          </Shimmer>
        </View>
      ) : null}
      <View style={{ alignItems: "flex-end", gap: 4, paddingLeft: 56 }}>
        {turn.context ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <Icon
              name={CONTEXT_ICONS[turn.context.kind] ?? "envelope"}
              size={13}
              color="mutedForeground"
            />
            <Text size="body" color="mutedForeground" numberOfLines={1}>
              {contextLabel(turn.context)}
            </Text>
          </View>
        ) : null}
        {turn.attachments?.length ? <TurnAttachments turn={turn} /> : null}
        {hasWords ? (
          <SwipeToReply
            onReply={quote && turn.text ? () => quote(citationText(turn.text), "You") : undefined}
          >
            <Bubble
              side="trailing"
              joinsAbove={joinsAbove}
              joinsBelow={joinsBelow}
              style={[
                { paddingHorizontal: 11, paddingTop: 6, paddingBottom: 7, gap: 6 },
                row.waiting && {
                  backgroundColor: "transparent",
                  borderWidth: 1,
                  borderStyle: "dashed",
                  borderColor: alpha(theme.colors.mutedForeground, 0.4),
                },
              ]}
            >
              {turn.skill ? (
                <Text
                  size="body"
                  weight="medium"
                  color="mutedForeground"
                  style={{ fontFamily: theme.fonts.mono }}
                >
                  /{turn.skill}
                </Text>
              ) : null}
              {turn.citations?.map((citation) => (
                <View key={citation.text} style={{ gap: 6 }}>
                  <QuotedReply text={citation.text} />
                  {citation.comment ? <Text size="base">{citation.comment}</Text> : null}
                </View>
              ))}
              {turn.text ? (
                <ChatMarkdown markdown={turn.text} reserve={room.reserve} source="You" />
              ) : null}
              <View
                onLayout={room.onLayout}
                style={
                  inlineStamp
                    ? { position: "absolute", right: 9, bottom: 5 }
                    : { alignSelf: "flex-end" }
                }
              >
                {time}
              </View>
            </Bubble>
          </SwipeToReply>
        ) : (
          <View style={{ paddingRight: 4 }}>{time}</View>
        )}
      </View>
    </View>
  );
}

/** A message quoted in a reply: the accent's bar, and the start of it. */
function QuotedReply({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: "row",
        borderRadius: theme.radius.lg,
        overflow: "hidden",
        backgroundColor: alpha(theme.colors.foreground, 0.06),
      }}
    >
      <View style={{ width: 4, backgroundColor: theme.colors.primary }} />
      <Text
        size="sm"
        color="mutedForeground"
        numberOfLines={3}
        style={{ flex: 1, paddingLeft: 10, paddingRight: 8, paddingVertical: 6 }}
      >
        {text.replace(/\n/g, " ")}
      </Text>
    </View>
  );
}

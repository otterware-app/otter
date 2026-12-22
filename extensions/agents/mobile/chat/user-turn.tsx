import { citationText } from "../../client/chat-cite.ts";
import { clockText } from "../../client/chat-time.ts";
import { contextLabel, type MessageRow } from "../../client/transcript.ts";
import { compactionLabel } from "../../client/work-log.ts";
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

type Steer = "steer" | "promoted";

function steerOf({ steered, turn: { intent } }: MessageRow): Steer | null {
  return steered ?? (intent === "steer" || intent === "promoted" ? intent : null);
}

type UserTurnProps = {
  row: MessageRow;
  answered: number;
  joinsAbove: boolean;
  joinsBelow: boolean;
};

export function UserTurn(props: UserTurnProps) {
  const { row, answered } = props;
  const { turn } = row;
  const hasWords = Boolean(turn.text || turn.skill || turn.citations?.length);
  return (
    <View style={{ gap: 6 }}>
      {row.compaction ? <CompactionLine output={row.compaction.output} /> : null}
      {row.waiting ? <CompactingPill /> : null}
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
          <MessageBubble {...props} />
        ) : (
          <View style={{ paddingRight: 4 }}>
            <Stamp row={row} answered={answered} />
          </View>
        )}
      </View>
    </View>
  );
}

function Stamp({ row, answered }: Pick<UserTurnProps, "row" | "answered">) {
  const { turn } = row;
  const steer = steerOf(row);
  return (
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
}

function CompactionLine({ output }: { output: string | undefined }) {
  const color = output ? "error" : "mutedForeground";
  return (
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
      <Icon name="rectangle.compress.vertical" size={12} weight="medium" color={color} />
      <Text size="xs" color={color}>
        {compactionLabel(output, false)}
      </Text>
    </View>
  );
}

function CompactingPill() {
  const theme = useTheme();
  return (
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
  );
}

function stampMeasureKey(row: MessageRow) {
  const { startedAt, spoken } = row.turn;
  return `${steerOf(row) ?? ""}${startedAt ? clockText(startedAt) : ""}${spoken ? "~" : "✓"}`;
}

function MessageBubble({ row, answered, joinsAbove, joinsBelow }: UserTurnProps) {
  const { turn } = row;
  const theme = useTheme();
  const { quote } = use(ChatTextContext);
  const inlineStamp = Boolean(turn.text) && endsInText(turn.text);
  const room = useStampRoom(inlineStamp ? stampMeasureKey(row) : undefined);
  return (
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
            inlineStamp ? { position: "absolute", right: 9, bottom: 5 } : { alignSelf: "flex-end" }
          }
        >
          <Stamp row={row} answered={answered} />
        </View>
      </Bubble>
    </SwipeToReply>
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

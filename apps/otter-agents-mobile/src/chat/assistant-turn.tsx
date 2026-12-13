import { chatChangeKey, chatChangeLine, mergeChatChanges } from "@otter/client/agents/chat-changes";
import { formatDuration } from "@otter/client/agents/chat-runs";
import { STOPPED, retryTurn } from "@otter/client/agents/chat-store";
import { clockText } from "@otter/client/agents/chat-time";
import { replyBubbles } from "@otter/client/agents/reply-bubbles";
import { deliveryLabel, type ReplyRow } from "@otter/client/agents/transcript";
import type { ChatTurn } from "@otter/contracts/chats";
import { bubbleColors } from "@otter/ui-native/components/bubble";
import { Button } from "@otter/ui-native/components/button";
import { Icon, type IconName } from "@otter/ui-native/components/icon";
import { Text } from "@otter/ui-native/components/text";
import { haptics } from "@otter/ui-native/haptics";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { useMappingHelper } from "@shopify/flash-list";
import { Pressable, View } from "react-native";

import { ReplyText, SpokenWords } from "./reply-text.tsx";
import { TypingBubble } from "./typing-bubble.tsx";
import { Shimmer, WorkLog } from "./work-log.tsx";

/** What the agent was doing on its last turn, while it runs. */
export type Live = "working" | "compacting" | "waiting";

/** A reply: its work folded under a pill, its answer a bubble a paragraph, and how it ended (AssistantTurnView). */
export function AssistantTurn({
  row,
  name,
  live,
  continued,
  expanded,
  onToggleFold,
  onFork,
  speaking = false,
}: {
  row: ReplyRow;
  /** The agent's name. */
  name: string;
  /** What the run is doing, while this reply is being written. */
  live: Live | null;
  /** The turn before it was a steer: its work continued the run. */
  continued: boolean;
  /** Whether this reply's work fold is open. */
  expanded: boolean;
  onToggleFold: (foldId: string) => void;
  onFork?: () => void;
  /** Being said in the call going on: its words light up as the voice reaches them. */
  speaking?: boolean;
}) {
  const theme = useTheme();
  const { turn, work, answer, layout } = row;
  const { getMappingKey } = useMappingHelper();
  const foldId = layout?.fold?.id ?? turn.id;
  const hasFold =
    Boolean(layout?.fold) || (live ? work.length > 0 : !layout?.foldedUnder && work.length > 0);
  const showsWork = layout?.foldedUnder ? work.length > 0 : expanded && work.length > 0;
  const bubbles = replyBubbles(answer);
  const steps = work.filter((item) => item.kind === "step").length;
  const summary = live
    ? { working: "Working…", compacting: "Compacting…", waiting: "Waiting…" }[live]
    : (layout?.fold?.label ??
      (turn.startedAt && turn.finishedAt && turn.finishedAt > turn.startedAt
        ? `${continued ? "Continued" : "Worked"} for ${formatDuration(turn.finishedAt - turn.startedAt)}`
        : steps > 0
          ? `Took ${steps} step${steps === 1 ? "" : "s"}`
          : continued
            ? "Continued"
            : "Worked"));
  const delivered = deliveryLabel(turn);
  const changes = row.showsChanges ? mergeChatChanges(turn.changes ?? []) : [];
  const time = !live && turn.finishedAt ? clockText(turn.finishedAt) : undefined;
  const replies = bubbles.map((markdown, index) => (
    <ReplyText
      key={getMappingKey(`${turn.id}-${index}`, index)}
      markdown={markdown}
      last={index === bubbles.length - 1}
      time={time}
      answer={time && index === bubbles.length - 1 ? answer : ""}
      onFork={onFork}
    />
  ));
  return (
    <View style={{ gap: 3, alignItems: "flex-start" }}>
      {delivered && turn.delivered ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            height: 26,
            paddingHorizontal: 10,
            marginBottom: 3,
            borderRadius: theme.radius.full,
            backgroundColor: bubbleColors(theme).incoming,
          }}
        >
          <Icon
            name={turn.delivered.kind === "automation" ? "clock" : "paperplane"}
            size={12}
            color="mutedForeground"
          />
          <Text size="xs" weight="medium" color="mutedForeground">
            {delivered}
          </Text>
        </View>
      ) : null}
      {hasFold ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={summary}
          accessibilityState={{ expanded }}
          onPress={() => {
            haptics.tap();
            onToggleFold(foldId);
          }}
          style={{
            height: 28,
            paddingHorizontal: 11,
            marginBottom: 3,
            justifyContent: "center",
            borderRadius: theme.radius.full,
            backgroundColor: bubbleColors(theme).incoming,
          }}
        >
          <Shimmer active={Boolean(live)}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Icon
                name={live ? "circle.dashed" : "gearshape.2"}
                size={12}
                weight="medium"
                color="mutedForeground"
              />
              <Text size="body" weight="medium" color="mutedForeground">
                {summary}
              </Text>
              <Icon
                name="chevron.right"
                size={10}
                weight="semibold"
                color="faintForeground"
                style={{ transform: [{ rotate: expanded ? "90deg" : "0deg" }] }}
              />
            </View>
          </Shimmer>
        </Pressable>
      ) : null}
      {showsWork ? (
        <View
          style={{
            alignSelf: "stretch",
            paddingHorizontal: 12,
            paddingVertical: 8,
            marginBottom: 3,
            borderRadius: 18,
            backgroundColor: bubbleColors(theme).incoming,
          }}
        >
          <WorkLog items={work} live={Boolean(live)} turnId={turn.id} />
        </View>
      ) : null}
      {speaking ? (
        <SpokenWords text={answer} done={turn.finishedAt !== undefined}>
          {replies}
        </SpokenWords>
      ) : (
        replies
      )}
      {row.working && !work.length ? <TypingBubble /> : null}
      {turn.error ? (
        <Failure error={turn.error} name={name} retry={row.retry} turnId={turn.id} />
      ) : null}
      {changes.length ? <Changes changes={changes} /> : null}
      {row.detached ? (
        <Text size="sm" color="mutedForeground">
          Lost {name} mid-reply. The rest shows here once it's back.
        </Text>
      ) : null}
      {turn.forked ? (
        <View
          style={{
            alignSelf: "stretch",
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            paddingTop: 8,
          }}
        >
          <View style={{ flex: 1, height: 1, backgroundColor: alpha(theme.colors.border, 0.7) }} />
          <Icon name="arrow.triangle.branch" size={13} color="mutedForeground" />
          <Text size="body" color="mutedForeground">
            Forked from conversation
          </Text>
          <View style={{ flex: 1, height: 1, backgroundColor: alpha(theme.colors.border, 0.7) }} />
        </View>
      ) : null}
    </View>
  );
}

function Failure({
  error,
  name,
  retry,
  turnId,
}: {
  error: string;
  name: string;
  retry: boolean;
  turnId: string;
}) {
  const theme = useTheme();
  const color = error === STOPPED ? "mutedForeground" : "error";
  return (
    <View style={{ gap: 8, alignItems: "flex-start" }}>
      <View
        style={{
          flexDirection: "row",
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: 9,
          borderRadius: 18,
          backgroundColor: bubbleColors(theme).incoming,
        }}
      >
        <Icon name="exclamationmark.circle" size={15} color={color} style={{ marginTop: 2 }} />
        <View style={{ gap: 2, flexShrink: 1 }}>
          <Text size="sm" weight="semibold" color={color}>
            {name} error
          </Text>
          <Text size="sm" color={color}>
            {error}
          </Text>
        </View>
      </View>
      {retry ? (
        <Button
          title="Retry"
          icon="arrow.clockwise"
          variant="secondary"
          size="sm"
          onPress={() => retryTurn(turnId)}
        />
      ) : null}
    </View>
  );
}

const CHANGE_ICONS: Record<string, IconName> = {
  draft: "square.and.pencil",
  thread: "envelope",
  label: "tag",
  view: "line.3.horizontal.decrease",
  theme: "paintpalette",
  event: "calendar",
};

/** What the agent changed in Otter: listed, to know it happened. */
function Changes({ changes }: { changes: NonNullable<ChatTurn["changes"]> }) {
  const theme = useTheme();
  return (
    <View
      style={{
        alignSelf: "stretch",
        marginTop: 3,
        marginRight: 44,
        borderRadius: 18,
        backgroundColor: bubbleColors(theme).incoming,
      }}
    >
      {changes.map((change, index) => {
        const line = chatChangeLine(change);
        return (
          <View
            key={chatChangeKey(change)}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 10,
              minHeight: 40,
              paddingHorizontal: 12,
              borderTopWidth: index > 0 ? 1 : 0,
              borderTopColor: alpha(theme.colors.border, 0.7),
            }}
          >
            <Icon
              name={CHANGE_ICONS[change.target.kind] ?? "doc"}
              size={14}
              color="mutedForeground"
              style={{ width: 21 }}
            />
            <Text size="sm" numberOfLines={1} style={{ flex: 1 }}>
              {change.title || line.kind}
            </Text>
            <Text size="body" color="mutedForeground">
              {line.action}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

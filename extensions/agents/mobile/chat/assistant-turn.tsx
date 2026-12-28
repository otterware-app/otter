import { chatChangeKey, chatChangeLine, mergeChatChanges } from "../../client/chat-changes.ts";
import { formatDuration, isReceived, NO_REPLY } from "../../client/chat-runs.ts";
import { STOPPED, retryTurn } from "../../client/chat-store.ts";
import { clockText } from "../../client/chat-time.ts";
import { replyBubbles } from "../../client/reply-bubbles.ts";
import { deliveryLabel, isScheduled, type ReplyRow } from "../../client/transcript.ts";
import type { ChatTurn } from "@otter/contracts/chats";
import { bubbleColors } from "@otter/ui-native/components/bubble";
import { Button } from "@otter/ui-native/components/button";
import { Icon, type IconName } from "@otter/ui-native/components/icon";
import { Text } from "@otter/ui-native/components/text";
import { haptics } from "@otter/ui-native/haptics";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { useMappingHelper } from "@shopify/flash-list";
import { Pressable, View } from "react-native";

import { ReceivedMessage } from "./received-message.tsx";
import { ReplyText, SpokenWords } from "./reply-text.tsx";
import { TypingBubble } from "./typing-bubble.tsx";
import { Shimmer, WorkLog } from "./work-log.tsx";

/** What the agent was doing on its last turn, while it runs. */
export type Live = "working" | "compacting" | "waiting";

const LIVE_SUMMARY: Record<Live, string> = {
  working: "Working…",
  compacting: "Compacting…",
  waiting: "Waiting…",
};

function doneSummary({ turn, work, layout }: ReplyRow, continued: boolean): string {
  if (layout?.fold) return layout.fold.label;
  const verb = continued ? "Continued" : "Worked";
  const { startedAt, finishedAt } = turn;
  if (startedAt && finishedAt && finishedAt > startedAt)
    return `${verb} for ${formatDuration(finishedAt - startedAt)}`;
  const steps = work.filter((item) => item.kind === "step").length;
  return steps > 0 ? `Took ${steps} step${steps === 1 ? "" : "s"}` : verb;
}

function workVisibility({ work, layout }: ReplyRow, live: boolean, expanded: boolean) {
  const hasWork = work.length > 0;
  const inEarlierFold = Boolean(layout?.foldedUnder);
  const onlyReceived = work.every(isReceived);
  return {
    showsFold: Boolean(layout?.fold) || (hasWork && (live || !(inEarlierFold || onlyReceived))),
    onlyReceived,
    showsWork: hasWork && (inEarlierFold || onlyReceived || expanded),
  };
}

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
  name: string;
  live: Live | null;
  continued: boolean;
  expanded: boolean;
  onToggleFold: (foldId: string) => void;
  onFork?: () => void;
  speaking?: boolean;
}) {
  const theme = useTheme();
  const { turn, work, layout } = row;
  const isLive = live !== null;
  const { showsFold, showsWork, onlyReceived } = workVisibility(row, isLive, expanded);
  const changes = row.showsChanges ? mergeChatChanges(turn.changes ?? []) : [];
  const rule = (
    <View style={{ flex: 1, height: 1, backgroundColor: alpha(theme.colors.border, 0.7) }} />
  );
  return (
    <View style={{ gap: 3, alignItems: "flex-start" }}>
      <DeliveredPill turn={turn} />
      {row.request ? <ReceivedMessage item={row.request} turnId={turn.id} /> : null}
      {showsFold ? (
        <WorkFold
          summary={live ? LIVE_SUMMARY[live] : doneSummary(row, continued)}
          live={isLive}
          expanded={expanded}
          onToggle={() => onToggleFold(layout?.fold?.id ?? turn.id)}
        />
      ) : null}
      {showsWork && onlyReceived ? <WorkLog items={work} live={isLive} turnId={turn.id} /> : null}
      {showsWork && !onlyReceived ? (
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
          <WorkLog items={work} live={isLive} turnId={turn.id} />
        </View>
      ) : null}
      <Answer row={row} live={isLive} speaking={speaking} onFork={onFork} />
      {layout?.silent && !row.detached ? (
        <Text size="sm" color="mutedForeground">
          {NO_REPLY}
        </Text>
      ) : null}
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
          {rule}
          <Icon name="arrow.triangle.branch" size={13} color="mutedForeground" />
          <Text size="body" color="mutedForeground">
            Forked from conversation
          </Text>
          {rule}
        </View>
      ) : null}
    </View>
  );
}

function DeliveredPill({ turn }: { turn: ChatTurn }) {
  const theme = useTheme();
  const label = deliveryLabel(turn);
  if (!label || !turn.delivered) return null;
  return (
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
        name={isScheduled(turn.delivered) ? "clock" : "paperplane"}
        size={12}
        color="mutedForeground"
      />
      <Text size="xs" weight="medium" color="mutedForeground">
        {label}
      </Text>
    </View>
  );
}

function WorkFold({
  summary,
  live,
  expanded,
  onToggle,
}: Record<"live" | "expanded", boolean> & { summary: string; onToggle: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={summary}
      accessibilityState={{ expanded }}
      onPress={() => {
        haptics.tap();
        onToggle();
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
      <Shimmer active={live}>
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
  );
}

function Answer({
  row: { turn, answer },
  live,
  speaking,
  onFork,
}: {
  row: ReplyRow;
  live: boolean;
  speaking: boolean;
  onFork?: () => void;
}) {
  const { getMappingKey } = useMappingHelper();
  const bubbles = replyBubbles(answer);
  const time = !live && turn.finishedAt ? clockText(turn.finishedAt) : undefined;
  const replies = bubbles.map((markdown, index) => {
    const last = index === bubbles.length - 1;
    return (
      <ReplyText
        key={getMappingKey(`${turn.id}-${index}`, index)}
        markdown={markdown}
        last={last}
        time={time}
        answer={time && last ? answer : ""}
        onFork={onFork}
      />
    );
  });
  if (!speaking) return replies;
  return (
    <SpokenWords text={answer} done={turn.finishedAt !== undefined}>
      {replies}
    </SpokenWords>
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

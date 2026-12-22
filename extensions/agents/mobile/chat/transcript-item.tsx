import type { MessageRow, ReplyRow, TranscriptRow } from "../../client/transcript.ts";
import { bubbleColors } from "@otter/ui-native/components/bubble";
import { Text } from "@otter/ui-native/components/text";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { memo, useCallback } from "react";
import { View } from "react-native";

import { AssistantTurn, type Live } from "./assistant-turn.tsx";
import type { TranscriptItemData } from "./transcript-items.ts";
import { UserTurn } from "./user-turn.tsx";

type ItemProps = {
  item: TranscriptItemData;
  name: string;
  live: Live | null;
  speaking: boolean;
  found: boolean;
  expanded: boolean;
  onToggleFold: (foldId: string) => void;
  onFork?: (turnId: string) => Promise<void>;
};

const sameValues = <T,>(a: T, b: T, keys: readonly (keyof T)[]) =>
  keys.every((key) => a[key] === b[key]);

function sameMessage(a: MessageRow, b: MessageRow) {
  return sameValues(a, b, ["waiting", "runStartedAt", "compaction", "steered"]);
}

function sameFold(a: ReplyRow["layout"], b: ReplyRow["layout"]) {
  return (
    a?.fold?.id === b?.fold?.id &&
    a?.fold?.label === b?.fold?.label &&
    a?.foldedUnder === b?.foldedUnder
  );
}

function sameReply(a: ReplyRow, b: ReplyRow) {
  return (
    sameValues(a, b, ["live", "working", "answer", "detached", "retry", "showsChanges"]) &&
    a.work.length === b.work.length &&
    a.work.every((item, i) => item === b.work[i]) &&
    sameFold(a.layout, b.layout)
  );
}

function sameRow(a: TranscriptRow, b: TranscriptRow) {
  if (a.turn !== b.turn) return false;
  if (a.kind === "message") return b.kind === "message" && sameMessage(a, b);
  return b.kind === "reply" && sameReply(a, b);
}

const looksTheSame = (a: ItemProps, b: ItemProps) =>
  sameValues(a, b, ["name", "live", "speaking", "found", "expanded", "onToggleFold", "onFork"]) &&
  sameValues(a.item, b.item, ["day", "gap", "joinsAbove", "joinsBelow", "answered", "continued"]) &&
  sameRow(a.item.row, b.item.row);

export const TranscriptItem = memo(function TranscriptItem({
  item,
  name,
  live,
  speaking,
  found,
  expanded,
  onToggleFold,
  onFork,
}: ItemProps) {
  const theme = useTheme();
  const { row } = item;
  const fork = useCallback(() => void onFork?.(row.turn.id), [onFork, row.turn.id]);
  return (
    <View
      style={{
        paddingHorizontal: 12,
        paddingBottom: item.gap,
        backgroundColor: found ? alpha(theme.colors.primary, 0.07) : undefined,
      }}
    >
      {item.day ? (
        <View style={{ paddingBottom: item.gap }}>
          <DayPill text={item.day} />
        </View>
      ) : null}
      {row.kind === "message" ? (
        <UserTurn
          row={row}
          answered={item.answered}
          joinsAbove={item.joinsAbove}
          joinsBelow={item.joinsBelow}
        />
      ) : (
        <AssistantTurn
          row={row}
          name={name}
          live={live}
          speaking={speaking}
          continued={item.continued}
          expanded={expanded}
          onToggleFold={onToggleFold}
          onFork={onFork ? fork : undefined}
        />
      )}
    </View>
  );
}, looksTheSame);

/** The day between messages, as WhatsApp marks it. */
function DayPill({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <View style={{ alignItems: "center", paddingBottom: 10 }}>
      <View
        accessibilityRole="header"
        style={{
          height: 24,
          paddingHorizontal: 10,
          justifyContent: "center",
          borderRadius: theme.radius.full,
          backgroundColor: bubbleColors(theme).incoming,
        }}
      >
        <Text size="xs" weight="semibold" color="mutedForeground">
          {text}
        </Text>
      </View>
    </View>
  );
}

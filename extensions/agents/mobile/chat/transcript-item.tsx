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

/** Unchanged turns keep their row: a reply streaming in redraws only itself. */
const unchanged = (a: ItemProps, b: ItemProps) => {
  const [x, y] = [a.item, b.item];
  const [r, s] = [x.row, y.row];
  return (
    r.turn === s.turn &&
    x.day === y.day &&
    x.gap === y.gap &&
    x.joinsAbove === y.joinsAbove &&
    x.joinsBelow === y.joinsBelow &&
    x.answered === y.answered &&
    x.continued === y.continued &&
    a.name === b.name &&
    a.live === b.live &&
    a.speaking === b.speaking &&
    a.found === b.found &&
    a.expanded === b.expanded &&
    a.onToggleFold === b.onToggleFold &&
    a.onFork === b.onFork &&
    (r.kind === "message" && s.kind === "message"
      ? r.waiting === s.waiting &&
        r.runStartedAt === s.runStartedAt &&
        r.compaction === s.compaction &&
        r.steered === s.steered
      : r.kind === "reply" &&
        s.kind === "reply" &&
        r.live === s.live &&
        r.working === s.working &&
        r.answer === s.answer &&
        r.work.length === s.work.length &&
        r.work.every((item, i) => item === s.work[i]) &&
        r.detached === s.detached &&
        r.retry === s.retry &&
        r.showsChanges === s.showsChanges &&
        r.layout?.fold?.id === s.layout?.fold?.id &&
        r.layout?.fold?.label === s.layout?.fold?.label &&
        r.layout?.foldedUnder === s.layout?.foldedUnder)
  );
};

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
}, unchanged);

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

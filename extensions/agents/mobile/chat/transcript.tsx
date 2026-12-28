import { isDetached } from "../../client/chat-list.ts";
import { layoutReplies } from "../../client/chat-runs.ts";
import { isCompacting, useChats, type Conversation } from "../../client/chat-store.ts";
import { useTalk } from "../../client/talk.ts";
import { FlashList } from "@shopify/flash-list";
import { createContext, use, useCallback, useMemo, useState } from "react";
import { View, type ScrollViewProps } from "react-native";
import { KeyboardChatScrollView } from "react-native-keyboard-controller";
import type { SharedValue } from "react-native-reanimated";

import type { Live } from "./assistant-turn.tsx";
import { FindBar } from "./find-bar.tsx";
import { ReceivedInContext } from "./received-message.tsx";
import { TranscriptItem } from "./transcript-item.tsx";
import { itemKey, itemType, transcriptItems, type TranscriptItemData } from "./transcript-items.ts";
import type { TranscriptFind } from "./use-transcript-find.ts";
import type { TranscriptScrollState } from "./use-transcript-scroll.ts";

const Footer = createContext<{
  height: SharedValue<number>;
  bottom: number;
  onEnd: (visible: boolean) => void;
} | null>(null);

/**
 * The transcript's scroll view: it makes room for the footer and the keyboard under its end,
 * lifts the end with the keyboard when it's in view, and dragging down takes the keyboard with the finger.
 */
function TranscriptScroll(props: ScrollViewProps) {
  const footer = use(Footer);
  return (
    <KeyboardChatScrollView
      {...props}
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
      keyboardLiftBehavior="always"
      offset={footer?.bottom}
      extraContentPadding={footer?.height}
      onEndVisible={footer?.onEnd}
    />
  );
}

function useTranscriptRows(chat: Conversation, { turns, foundId }: TranscriptFind) {
  const id = chat.id;
  const run = useChats((s) => s.runs[id]);
  const asking = useChats((s) =>
    Boolean(
      run &&
      (s.approvals.some((a) => a.requestId === run.requestId) ||
        s.questions.some((q) => q.requestId === run.requestId)),
    ),
  );
  const lastId = chat.turns.at(-1)?.id ?? "";
  const retryable = useChats((s) => s.retries[lastId] !== undefined);
  const detached = isDetached({ runs: run ? { [id]: run } : {} }, chat);
  const live: Live | null = run
    ? isCompacting(chat.turns)
      ? "compacting"
      : run.waiting
        ? "waiting"
        : "working"
    : null;

  const [expandedFolds, setExpandedFolds] = useState<Set<string>>(() => new Set());
  const toggleFold = useCallback((foldId: string) => {
    setExpandedFolds((prev) => {
      const next = new Set(prev);
      if (next.has(foldId)) next.delete(foldId);
      else next.add(foldId);
      return next;
    });
  }, []);

  const streaming = Boolean(run);
  const waiting = Boolean(run?.waiting);
  const layouts = useMemo(
    () => layoutReplies(turns, { streaming, asking, waiting }),
    [turns, streaming, asking, waiting],
  );
  const expanded = useMemo(() => {
    if (!foundId) return expandedFolds;
    const next = new Set(expandedFolds);
    next.add(foundId);
    const foldedUnder = layouts.get(foundId)?.foldedUnder;
    if (foldedUnder) next.add(foldedUnder);
    return next;
  }, [expandedFolds, foundId, layouts]);
  const items = useMemo(
    () =>
      transcriptItems(turns, layouts, {
        streaming,
        detached,
        retryable,
        expanded,
      }),
    [turns, layouts, streaming, detached, retryable, expanded],
  );
  const inCall = useTalk((s) => s.call?.chatId === id && s.call.liveAt !== null);
  const lastTurn = turns.at(-1);
  const speakingId =
    inCall && lastTurn?.role === "assistant" && lastTurn.spoken ? lastTurn.id : null;
  return { items, live, speakingId, expanded, toggleFold };
}

export function Transcript({
  chat,
  name,
  find,
  scroll,
  onFork,
}: {
  chat: Conversation;
  name: string;
  find: TranscriptFind;
  scroll: TranscriptScrollState;
  onFork?: (turnId: string) => Promise<void>;
}) {
  const { foundId } = find;
  const { items, live, speakingId, expanded, toggleFold } = useTranscriptRows(chat, find);
  const renderItem = useCallback(
    ({ item }: { item: TranscriptItemData }) => {
      const foldId =
        item.row.kind === "reply" ? (item.row.layout?.fold?.id ?? item.row.turn.id) : "";
      return (
        <TranscriptItem
          item={item}
          name={name}
          live={item.row.kind === "reply" && item.row.live ? live : null}
          speaking={item.row.turn.id === speakingId}
          found={foundId === item.row.turn.id}
          expanded={item.row.kind === "reply" && expanded.has(foldId)}
          onToggleFold={toggleFold}
          onFork={onFork}
        />
      );
    },
    [name, live, speakingId, foundId, expanded, toggleFold, onFork],
  );
  const inChat = useMemo(
    () => ({ chatId: chat.id, provider: chat.provider }),
    [chat.id, chat.provider],
  );
  return (
    <ReceivedInContext value={inChat}>
      <Footer value={scroll.footer}>
        <FlashList
          {...scroll.listProps}
          data={items}
          keyExtractor={itemKey}
          getItemType={itemType}
          renderItem={renderItem}
          renderScrollComponent={TranscriptScroll}
          // End scrolling and keyboard adjustments clamp to a top offset of zero.
          contentInsetAdjustmentBehavior="never"
          automaticallyAdjustsScrollIndicatorInsets={false}
          initialScrollIndex={items.length > 0 ? items.length - 1 : undefined}
        />
      </Footer>
      {find.finding ? (
        <View style={{ position: "absolute", top: scroll.headerHeight + 6, left: 0, right: 0 }}>
          <FindBar {...find.bar} />
        </View>
      ) : null}
    </ReceivedInContext>
  );
}

import { listRowId } from "../../client/list-keys.ts";
import type { MessageSummary } from "../../client/types.ts";
import { startup } from "@otter/mobile/start";
import { Button } from "@otter/ui-native/components/button";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { Icon } from "@otter/ui-native/components/icon";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { FlashList, type ListRenderItemInfo } from "@shopify/flash-list";
import { useCallback, type ReactElement } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, withTiming } from "react-native-reanimated";

import { MAIL_BAR_HEIGHT } from "@otter/otter-mail-mobile/extension-kit/frame/mail-bar";
import { dayLabel } from "../format-date.ts";
import type { Row } from "./rows.ts";
import type { MailboxListState } from "./use-mailbox-list.ts";

export function MessageList({
  state,
  title,
  header,
  renderMessage,
  syncing,
  emptyDetail,
}: {
  state: MailboxListState;
  title: string;
  header: ReactElement;
  renderMessage: (message: MessageSummary) => ReactElement | null;
  syncing?: boolean;
  emptyDetail?: string;
}) {
  const { list, rows, messages, toggleDay, loadMore, refreshing, syncNow, unreadOnly } = state;
  const renderRow = useCallback(
    ({ item }: ListRenderItemInfo<Row>) =>
      "day" in item ? (
        <DayHeader key={item.day} {...item} onToggle={() => toggleDay(item.day)} />
      ) : (
        renderMessage(item.message)
      ),
    [toggleDay, renderMessage],
  );
  return (
    <FlashList
      ref={list}
      data={rows}
      extraData={renderMessage}
      getItemType={(item) => ("day" in item ? "day" : "thread")}
      keyExtractor={(item) =>
        "day" in item
          ? `day:${item.day}`
          : `${item.message.accountId ?? ""}:${listRowId(item.message)}`
      }
      renderItem={renderRow}
      onViewableItemsChanged={({ viewableItems }) => {
        if (!startup.listShownAt && viewableItems.some(({ item }) => "message" in item))
          startup.listShownAt = Date.now();
      }}
      contentInsetAdjustmentBehavior="automatic"
      contentInset={{ bottom: MAIL_BAR_HEIGHT }}
      scrollIndicatorInsets={{ bottom: MAIL_BAR_HEIGHT }}
      contentContainerStyle={{ paddingBottom: 24 }}
      onEndReached={loadMore}
      onRefresh={syncNow}
      refreshing={refreshing}
      ListHeaderComponent={header}
      ListEmptyComponent={
        messages.isLoading || syncing ? (
          <View style={{ paddingTop: 70 }}>
            <Spinner />
          </View>
        ) : (
          <EmptyState
            icon="tray"
            title={
              messages.isError
                ? "Couldn't load messages"
                : unreadOnly
                  ? "No unread messages"
                  : `Nothing in ${title}`
            }
            description={emptyDetail ?? messages.error?.message}
            actions={messages.isError ? <Button title="Try again" onPress={syncNow} /> : undefined}
          />
        )
      }
      ListFooterComponent={messages.isFetchingNextPage ? <Spinner /> : null}
    />
  );
}

function DayHeader({
  day,
  count,
  unread,
  collapsed,
  onToggle,
}: {
  day: number;
  count: number;
  unread: number;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const chevron = useAnimatedStyle(() => ({
    transform: [{ rotate: withTiming(collapsed ? "-90deg" : "0deg", { duration: 300 }) }],
  }));
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: !collapsed }}
      onPress={onToggle}
      style={[styles.day, styles.dayGap]}
    >
      <Animated.View style={chevron}>
        <Icon name="chevron.down" size={9} color="mutedForeground" />
      </Animated.View>
      <Text size="body" weight="medium" style={{ flex: 1 }}>
        {dayLabel(day)}
      </Text>
      <Text size="body" color="mutedForeground" tabular>
        {count}
        {unread > 0 ? ` · ${unread} unread` : ""}
      </Text>
    </Pressable>
  );
}
const styles = StyleSheet.create({
  day: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 20,
    minHeight: 44,
  },
  dayGap: { marginTop: 22 },
});

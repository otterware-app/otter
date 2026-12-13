import { Chip } from "@otter/ui-native/components/chip";
import { ScrollView, View } from "react-native";

import { AgentAvatar } from "@otter/otter-agents-mobile/extension-kit/agents/agent-avatar";
import { UsageCard } from "@otter/otter-agents-mobile/extension-kit/frame/usage-card";
import type { ChatListMode } from "./chat-list-items.ts";
import { SearchField } from "./search-field.tsx";
import type { ChatListFilters } from "./use-chat-list.ts";

export function ChatListHeader({
  filters,
  mode,
  onChange,
}: {
  filters: ChatListFilters;
  mode: ChatListMode;
  onChange: (query: string) => void;
}) {
  const { shelf, setShelf, filtered, setFilter, counts } = filters;
  return (
    <>
      {mode.kind === "search" ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 6 }}>
          <SearchField prompt="Search chats" text={mode.query} onChange={onChange} autoFocus />
        </View>
      ) : null}
      {mode.kind === "select" || (mode.kind === "search" && mode.query.trim()) ? null : (
        <>
          <View style={{ paddingHorizontal: 16, paddingBottom: 10 }}>
            <UsageCard />
          </View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 8, paddingHorizontal: 16 }}
          >
            <Chip
              text="Active"
              count={counts.active}
              selected={shelf === "active"}
              onPress={() => setShelf("active")}
            />
            <Chip
              text="Snoozed"
              count={counts.snoozed}
              selected={shelf === "snoozed"}
              onPress={() => setShelf("snoozed")}
            />
            <Chip
              text="Settled"
              count={counts.settled}
              selected={shelf === "settled"}
              onPress={() => setShelf("settled")}
            />
            {filtered ? (
              <Chip
                text={filtered.name}
                selected
                removable
                leading={
                  <AgentAvatar agent={filtered.id} gatewayAgent={filtered.agent} size={14} />
                }
                accessibilityLabel={`${filtered.name}, show all agents`}
                onPress={() => setFilter(null)}
              />
            ) : null}
          </ScrollView>
        </>
      )}
    </>
  );
}

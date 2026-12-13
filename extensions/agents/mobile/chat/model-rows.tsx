import type { ProviderModel, ProviderSnapshot } from "../../client/api.ts";
import { agentUnavailable, type AgentItem } from "../../client/model-picker.ts";
import { modelKey, toggleFavorite } from "../../client/model-prefs.ts";
import { Icon } from "@otter/ui-native/components/icon";
import { Separator } from "@otter/ui-native/components/separator";
import { Text } from "@otter/ui-native/components/text";
import { alpha, useTheme } from "@otter/ui-native/theme";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AgentAvatar } from "@otter/otter-agents-mobile/extension-kit/agents/agent-avatar";

export function ModelGroup({
  header,
  star = false,
  children,
}: {
  header: string;
  star?: boolean;
  children: ReactNode;
}) {
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14 }}>
        {star ? <Icon name="star.fill" size={12} color="mutedForeground" /> : null}
        <Text size="sm" weight="medium" color="mutedForeground">
          {header}
        </Text>
      </View>
      <View>{children}</View>
    </View>
  );
}

/** A grouped card's row: rounded at the group's ends, a hairline above all but the first. */
function Card({
  first,
  last,
  inset,
  children,
}: {
  first: boolean;
  last: boolean;
  inset: number;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        backgroundColor: theme.colors.card,
        borderTopLeftRadius: first ? 14 : 0,
        borderTopRightRadius: first ? 14 : 0,
        borderBottomLeftRadius: last ? 14 : 0,
        borderBottomRightRadius: last ? 14 : 0,
        borderCurve: "continuous",
      }}
    >
      {first ? null : <Separator inset={inset} />}
      {children}
    </View>
  );
}

export function AgentRow({
  item,
  first,
  last,
  selected,
  onPick,
}: {
  item: AgentItem;
  first: boolean;
  last: boolean;
  selected: boolean;
  onPick: () => void;
}) {
  const status = agentUnavailable(item.provider);
  const detail = [item.agent ? item.provider.name : null, status].filter(Boolean).join(" · ");
  return (
    <Card first={first} last={last} inset={54}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected }}
        accessibilityLabel={detail ? `${item.name}, ${detail}` : item.name}
        onPress={onPick}
        style={{
          minHeight: 54,
          paddingHorizontal: 16,
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
        }}
      >
        <AgentAvatar agent={item.provider.id} gatewayAgent={item.agent} size={28} />
        <View style={{ flex: 1, gap: 1 }}>
          <Text size="base" weight="medium" numberOfLines={1}>
            {item.name}
          </Text>
          {detail ? (
            <Text size="body" color="mutedForeground" numberOfLines={1}>
              {detail}
            </Text>
          ) : null}
        </View>
        {selected ? <Icon name="checkmark" size={14} weight="semibold" /> : null}
      </Pressable>
    </Card>
  );
}

export function ModelRow({
  provider,
  model,
  first,
  last = true,
  showAgent = false,
  selected,
  starred,
  onPick,
}: {
  provider: ProviderSnapshot;
  model: ProviderModel;
  first: boolean;
  last?: boolean;
  showAgent?: boolean;
  selected: boolean;
  starred: boolean;
  onPick: () => void;
}) {
  const theme = useTheme();
  return (
    <Card first={first} last={last} inset={16}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          paddingLeft: 16,
          paddingRight: 8,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected }}
          accessibilityLabel={model.name}
          onPress={onPick}
          style={{ flex: 1, minHeight: 46, flexDirection: "row", alignItems: "center", gap: 8 }}
        >
          {showAgent ? <AgentAvatar agent={provider.id} size={20} /> : null}
          <Text size="base" weight="medium" numberOfLines={1} style={{ flexShrink: 1 }}>
            {model.name}
          </Text>
          {model.isDefault ? (
            <View
              style={{
                height: 18,
                paddingHorizontal: 6,
                justifyContent: "center",
                borderRadius: theme.radius.pill,
                backgroundColor: alpha(theme.colors.foreground, 0.07),
              }}
            >
              <Text size="3xs" weight="bold" color="mutedForeground" style={{ letterSpacing: 0.5 }}>
                DEFAULT
              </Text>
            </View>
          ) : null}
          <View style={{ flex: 1 }} />
          {selected ? <Icon name="checkmark" size={14} weight="semibold" /> : null}
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={starred ? "Remove from favorites" : "Add to favorites"}
          onPress={() => toggleFavorite(modelKey(provider.id, model.slug))}
          style={{ width: 32, height: 44, alignItems: "center", justifyContent: "center" }}
        >
          <Icon
            name={starred ? "star.fill" : "star"}
            size={16}
            color={starred ? "warning" : "faintForeground"}
          />
        </Pressable>
      </View>
    </Card>
  );
}

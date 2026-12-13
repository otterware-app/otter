import { Glass, GlassGroup } from "@otter/ui-native/components/glass";
import { Text } from "@otter/ui-native/components/text";
import { Pressable, View } from "react-native";

function Action({
  title,
  width,
  disabled,
  destructive = false,
  onPress,
}: {
  title: string;
  width: number;
  disabled: boolean;
  destructive?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
    >
      <Glass
        interactive={!disabled}
        style={{ width, height: 50, alignItems: "center", justifyContent: "center" }}
      >
        <View style={{ opacity: disabled ? 0.35 : 1 }}>
          <Text weight="medium" color={destructive ? "error" : "foreground"}>
            {title}
          </Text>
        </View>
      </Glass>
    </Pressable>
  );
}

/** What selected chats can have done to them at once, in a shared Liquid Glass container. */
export function SelectionBar({
  disabled,
  canRead,
  settle,
  read,
  remove,
}: {
  disabled: boolean;
  canRead: boolean;
  settle: () => void;
  read: () => void;
  remove: () => void;
}) {
  return (
    <GlassGroup spacing={12} style={{ flexDirection: "row", justifyContent: "space-between" }}>
      <Action title="Settle" width={110} disabled={disabled} onPress={settle} />
      <Action title="Read" width={90} disabled={disabled || !canRead} onPress={read} />
      <Action title="Delete…" width={110} disabled={disabled} destructive onPress={remove} />
    </GlassGroup>
  );
}

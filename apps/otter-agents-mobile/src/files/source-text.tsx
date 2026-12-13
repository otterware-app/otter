import { Text } from "@otter/ui-native/components/text";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { FlashList } from "@shopify/flash-list";
import { useMemo } from "react";
import { ScrollView, View, useWindowDimensions } from "react-native";

/** A character's width in the mono face at 12, with room to spare, for lines that don't wrap. */
const MONO_WIDTH = 7.6;

/** A text file as it is: a line each, numbered, the one a link named marked. */
export function SourceText({
  text,
  wrap,
  line,
}: {
  text: string;
  wrap: boolean;
  line: number | null;
}) {
  const theme = useTheme();
  const screen = useWindowDimensions();
  const lines = useMemo(() => text.split("\n"), [text]);
  const gutter = String(lines.length).length * 7.5 + 12;
  const longest = useMemo(() => lines.reduce((most, l) => Math.max(most, l.length), 0), [lines]);
  const mono = { fontFamily: theme.fonts.mono };
  const list = (
    <FlashList
      data={lines}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ paddingVertical: 10 }}
      initialScrollIndex={line ? Math.min(lines.length - 1, Math.max(0, line - 8)) : undefined}
      renderItem={({ item, index }) => (
        <View
          style={{
            flexDirection: "row",
            gap: 10,
            paddingVertical: 1.5,
            paddingRight: 14,
            backgroundColor: index + 1 === line ? alpha(theme.colors.ring, 0.1) : undefined,
          }}
        >
          <Text
            size="2xs"
            color="faintForeground"
            style={[mono, { width: gutter, textAlign: "right", paddingTop: 1 }]}
          >
            {index + 1}
          </Text>
          <Text
            size="xs"
            selectable
            numberOfLines={wrap ? undefined : 1}
            style={[mono, { flex: 1 }]}
          >
            {item || " "}
          </Text>
        </View>
      )}
    />
  );
  if (wrap) return list;
  return (
    <ScrollView horizontal contentInsetAdjustmentBehavior="automatic">
      <View
        style={{
          width: Math.max(screen.width, gutter + 10 + longest * MONO_WIDTH * screen.fontScale + 14),
        }}
      >
        {list}
      </View>
    </ScrollView>
  );
}

import { parseDelimited } from "@otter/extension-otter-drive/shared/table";
import { Chip } from "@otter/ui-native/components/chip";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { Text } from "@otter/ui-native/components/text";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { FlashList } from "@shopify/flash-list";
import { useMemo, useState } from "react";
import { ScrollView, View } from "react-native";

import { Centered, Truncated } from "./preview-state.tsx";

export function Workbook({
  sheets,
  truncated,
}: {
  sheets: { name: string; rows: string[][] }[];
  truncated: boolean;
}) {
  const [open, setOpen] = useState(0);
  const sheet = sheets[open] ?? sheets[0];
  return (
    <View style={{ flex: 1 }}>
      {sheets.length > 1 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ flexGrow: 0 }}
          contentContainerStyle={{ gap: 8, paddingHorizontal: 16, paddingVertical: 8 }}
        >
          {sheets.map((s, i) => (
            <Chip key={s.name} text={s.name} selected={i === open} onPress={() => setOpen(i)} />
          ))}
        </ScrollView>
      ) : null}
      <Table key={open} rows={sheet?.rows ?? []} truncated={truncated} />
    </View>
  );
}

export function DelimitedTable({
  text,
  delimiter,
  truncated,
}: {
  text: string;
  delimiter: string;
  truncated: boolean;
}) {
  const rows = useMemo(() => parseDelimited(text, delimiter), [text, delimiter]);
  return <Table rows={rows} truncated={truncated} />;
}

const COLUMN = 150;
const NUMBER = 44;

/** A table as a sheet draws it: the first row as its header, held at the top; scrolls both ways. */
function Table({ rows, truncated }: { rows: string[][]; truncated: boolean }) {
  const theme = useTheme();
  const width = useMemo(() => rows.reduce((most, r) => Math.max(most, r.length), 0), [rows]);
  if (!rows.length)
    return (
      <Centered>
        <EmptyState title="This table is empty" />
      </Centered>
    );
  const line = alpha(theme.colors.border, 0.8);
  const row = (cells: string[], index: number, header: boolean) => (
    <View
      style={{
        flexDirection: "row",
        height: 36,
        alignItems: "center",
        borderBottomWidth: 1,
        borderColor: line,
        backgroundColor: header
          ? theme.colors.card
          : index % 2 === 0
            ? undefined
            : alpha(theme.colors.foreground, 0.025),
      }}
    >
      <Text
        size="xs"
        color="faintForeground"
        tabular
        style={{ width: NUMBER, textAlign: "right", paddingRight: 10 }}
      >
        {header ? "" : index}
      </Text>
      {Array.from({ length: width }, (_, j) => (
        <Text
          key={j}
          size="body"
          weight={header ? "semibold" : "regular"}
          numberOfLines={1}
          style={{
            width: COLUMN,
            paddingHorizontal: 10,
            borderLeftWidth: 1,
            borderColor: line,
            lineHeight: 36,
          }}
        >
          {cells[j] ?? ""}
        </Text>
      ))}
    </View>
  );
  return (
    <View style={{ flex: 1 }}>
      {truncated ? <Truncated /> : null}
      <ScrollView horizontal contentInsetAdjustmentBehavior="automatic">
        <View style={{ width: NUMBER + width * COLUMN }}>
          <FlashList
            data={rows}
            stickyHeaderIndices={[0]}
            contentInsetAdjustmentBehavior="automatic"
            contentContainerStyle={{ paddingBottom: 40 }}
            renderItem={({ item, index }) => row(item, index, index === 0)}
          />
        </View>
      </ScrollView>
    </View>
  );
}

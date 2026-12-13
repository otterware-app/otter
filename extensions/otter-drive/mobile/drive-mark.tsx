import type { DriveFolder } from "@otter/extension-otter-drive/shared/api";
import { Icon } from "@otter/ui-native/components/icon";
import { Text } from "@otter/ui-native/components/text";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { View } from "react-native";

const COLORS = ["#ff9500", "#34c759", "#00c7be", "#007aff", "#5856d6", "#af52de", "#ff2d55"];

function colorOf(id: string): string {
  let hash = 0;
  for (const c of id) hash = (hash * 31 + c.charCodeAt(0)) | 0;
  return COLORS[Math.abs(hash) % COLORS.length]!;
}

function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/);
  return (
    words.length > 1 ? `${words[0]![0]}${words[1]![0]}` : words[0]!.slice(0, 2)
  ).toUpperCase();
}

/** A drive's mark, as the web's (`ui/drive-mark.tsx`): My Drive's glyph, a shared drive's initials on its color. */
export function DriveMark({
  folder,
  size = 18,
}: {
  folder: Pick<DriveFolder, "id" | "name" | "kind">;
  size?: number;
}) {
  const theme = useTheme();
  const square = {
    width: size,
    height: size,
    borderRadius: size * 0.28,
    borderCurve: "continuous" as const,
    alignItems: "center" as const,
    justifyContent: "center" as const,
  };
  if (folder.kind === "personal")
    return (
      <View style={[square, { backgroundColor: theme.colors.foreground }]}>
        <Icon name="externaldrive.fill" size={size * 0.5} color="canvas" />
      </View>
    );
  return (
    <View style={[square, { backgroundColor: colorOf(folder.id) }]}>
      <Text weight="bold" style={{ color: "#fff", fontSize: size * 0.42, lineHeight: size * 0.5 }}>
        {initialsOf(folder.name)}
      </Text>
    </View>
  );
}

export function SharedMark({ size = 18 }: { size?: number }) {
  const theme = useTheme();
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size * 0.28,
        borderCurve: "continuous",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: alpha(theme.colors.foreground, 0.08),
      }}
    >
      <Icon name="person.2.fill" size={size * 0.5} color="mutedForeground" />
    </View>
  );
}

import { useNow } from "@otter/extension-agents/client/chat-shelves";
import { dayText } from "@otter/extension-agents/client/chat-time";
import { useLatest } from "@otter/client/use-latest";
import type { DriveArtifact } from "@otter/extension-otter-drive/shared/api";
import { Text } from "@otter/ui-native/components/text";
import { Stack, router, useIsFocused } from "expo-router";
import { View } from "react-native";

import { toolbarMenuItems, openShare, useDocumentActions } from "./actions.tsx";

export function DocumentTitle({ a, version }: { a: DriveArtifact; version: number | null }) {
  const now = useNow(60_000);
  const line = version
    ? `Version ${version} · not the current one`
    : [
        dayText(Date.parse(a.updatedAt), now, null),
        a.current?.createdBy,
        a.versionCount > 1 ? `v${a.current?.number ?? a.versionCount}` : null,
      ]
        .filter(Boolean)
        .join(" · ");
  return (
    <View style={{ alignItems: "center", maxWidth: 200 }} accessible accessibilityRole="header">
      <Text size="md" weight="semibold" numberOfLines={1}>
        {a.title}
      </Text>
      <Text size="xs" color={version ? "warningForeground" : "mutedForeground"} numberOfLines={1}>
        {line}
      </Text>
    </View>
  );
}

export function DocumentToolbar({
  a,
  folderId,
  version,
  versions,
  choose,
  promote,
}: {
  a: DriveArtifact;
  folderId: string | undefined;
  version: number | null;
  versions: { number: number; label: string }[];
  choose: (version: number) => void;
  promote?: () => void;
}) {
  const focused = useLatest(useIsFocused());
  const groups = useDocumentActions(a, {
    folderId,
    version,
    onGone: () => {
      if (focused.current) router.back();
    },
  });
  const shown = version ?? a.current?.number;
  return (
    <Stack.Toolbar placement="right">
      <Stack.Toolbar.Button
        icon="person.badge.plus"
        accessibilityLabel="Share"
        onPress={() =>
          openShare({ type: "artifact", id: a.id, name: a.title, folderId, url: a.url })
        }
      />
      <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel="Document actions">
        {versions.length > 1 ? (
          <Stack.Toolbar.Menu inline>
            <Stack.Toolbar.Menu icon="clock.arrow.circlepath" title="Versions">
              {versions.map((v) => (
                <Stack.Toolbar.MenuAction
                  key={v.number}
                  isOn={v.number === shown}
                  subtitle={v.number === a.current?.number ? "Current" : undefined}
                  onPress={() => choose(v.number)}
                >
                  {`v${v.number} · ${v.label}`}
                </Stack.Toolbar.MenuAction>
              ))}
            </Stack.Toolbar.Menu>
            {promote ? (
              <Stack.Toolbar.MenuAction icon="arrow.uturn.backward.circle" onPress={promote}>
                Make this version current
              </Stack.Toolbar.MenuAction>
            ) : null}
          </Stack.Toolbar.Menu>
        ) : null}
        {toolbarMenuItems(groups.map((g) => g.filter((x) => x.id !== "share")))}
      </Stack.Toolbar.Menu>
    </Stack.Toolbar>
  );
}

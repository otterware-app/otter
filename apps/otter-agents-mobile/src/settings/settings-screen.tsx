import { SettingsIndex } from "@otter/mobile/settings/settings-index";
import { AgentMark } from "@otter/ui-native/components/agent-mark";
import { SettingsRow, SettingsSection } from "@otter/ui-native/components/settings";
import { useTheme } from "@otter/ui-native/theme";
import { Stack, router } from "expo-router";

import { DEV_TOOLS, usageAvailable } from "../core.ts";
import { DriveSettingsRow } from "@otter/extension-otter-drive/mobile/drive-settings";

export function SettingsScreen() {
  const theme = useTheme();
  return (
    <>
      <Stack.Screen options={{ title: "Settings" }} />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button
          icon="xmark"
          accessibilityLabel="Close"
          onPress={() => router.back()}
        />
      </Stack.Toolbar>
      <SettingsIndex
        onOtterAccount={() => router.push("/settings/otter")}
        modules={[
          <SettingsRow
            key="agents"
            title="Agents"
            icon={<AgentMark size={17} color={theme.colors.foreground} />}
            onPress={() => router.push("/settings/agents")}
          />,
          <DriveSettingsRow key="drive" />,
        ]}
        usage={usageAvailable}
        onLicenses={() => router.push("/settings/licenses")}
      >
        {DEV_TOOLS ? (
          <SettingsSection title="Development">
            <SettingsRow
              title="Components"
              icon="square.grid.2x2"
              onPress={() => router.push("/gallery")}
            />
            <SettingsRow
              title="Self-test"
              icon="checkmark.seal"
              onPress={() => router.push("/self-test")}
            />
          </SettingsSection>
        ) : null}
      </SettingsIndex>
    </>
  );
}

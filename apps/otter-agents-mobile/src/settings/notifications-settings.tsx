import {
  AGENT_NOTIFICATIONS_OPTIONS,
  phoneNotificationsDescription,
  useAgentNotificationsMode,
} from "@otter/extension-agents/client/agent-settings";
import {
  SettingsPage,
  SettingsSection,
  SettingsSwitchRow,
} from "@otter/ui-native/components/settings";
import { Stack } from "expo-router";

import { useDeviceNotifications } from "../notifications/device.ts";
import { PickerRow } from "@otter/ui-native/components/picker-row";

export function NotificationsSection() {
  const { mode, update } = useAgentNotificationsMode();
  const device = useDeviceNotifications();
  return (
    <SettingsSection footer={device.enabled ? phoneNotificationsDescription(mode) : undefined}>
      <SettingsSwitchRow
        title="Notifications"
        icon="bell.badge"
        value={device.enabled}
        onValueChange={device.update}
      />
      {device.enabled ? (
        <PickerRow
          title="Notify about"
          icon="line.3.horizontal.decrease"
          value={mode ?? "all"}
          options={AGENT_NOTIFICATIONS_OPTIONS}
          onChange={(next) => update(next as (typeof AGENT_NOTIFICATIONS_OPTIONS)[number]["value"])}
          disabled={mode === null}
        />
      ) : null}
    </SettingsSection>
  );
}

/** Settings › Notifications: what agents notify about. */
export function NotificationsSettings() {
  return (
    <SettingsPage>
      <Stack.Screen options={{ title: "Notifications" }} />
      <NotificationsSection />
    </SettingsPage>
  );
}

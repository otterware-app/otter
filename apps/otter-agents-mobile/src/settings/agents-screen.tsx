import { useAgentProviders } from "@otter/extension-agents/client/agent-providers";
import { formatAgo, lastChecked } from "@otter/extension-agents/client/agent-settings";
import { SettingsPage, SettingsRow, SettingsSection } from "@otter/ui-native/components/settings";
import { Stack, router } from "expo-router";
import { useState } from "react";

import { AgentsSection } from "./agents-section.tsx";
import { NotificationsSection } from "./notifications-settings.tsx";

/** Settings › Agents, as the Mac's Agents pane: your agents, then chat and notifications. */
export function AgentsScreen() {
  const providers = useAgentProviders().data?.providers ?? [];
  const checked = lastChecked(providers);
  const [now] = useState(Date.now);
  return (
    <>
      <Stack.Screen options={{ title: "Agents" }} />
      <SettingsPage>
        <AgentsSection footer={checked ? `Checked ${formatAgo(now - checked)}` : undefined} />
        <SettingsSection>
          <SettingsRow
            title="Chat"
            icon="bubble.left.and.bubble.right"
            onPress={() => router.push("/settings/chat")}
          />
        </SettingsSection>
        <NotificationsSection />
      </SettingsPage>
    </>
  );
}

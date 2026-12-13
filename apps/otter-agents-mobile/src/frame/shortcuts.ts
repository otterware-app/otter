import { providersKey } from "@otter/extension-agents/client/agent-providers";
import { agentApi } from "@otter/extension-agents/client/api";
import { newChat, useChats } from "@otter/extension-agents/client/chat-store";
import { host } from "@otter/client/host";
import { useQueryClient } from "@tanstack/react-query";
import { requireNativeModule, type EventSubscription } from "expo";
import { router, useRootNavigationState } from "expo-router";
import { useEffect } from "react";

import { closeSheets, openChat } from "./navigation.ts";

const shortcuts = requireNativeModule<{
  take(): Promise<string | null>;
  addListener(event: "request", listener: () => void): EventSubscription;
}>("OtterAgentShortcuts");

/**
 * What the app's App Intents ask (New Chat, from Shortcuts or the Action Button), once the
 * router is ready and you're signed in: the one waiting since launch, then each as it comes.
 * New Chat is the ask bar's: the selected agent's new chat, or agent setup when there's none.
 */
export function useFollowShortcuts(signedIn: boolean) {
  const navigationKey = useRootNavigationState()?.key;
  const qc = useQueryClient();
  const owner = useChats((s) => s.owner);

  useEffect(() => {
    if (!signedIn || !owner || !navigationKey) return;
    let active = true;
    const current = () => active && useChats.getState().owner === owner;
    async function take() {
      if ((await shortcuts.take()) !== "new-chat" || !current()) return;
      const { selected } = await qc.ensureQueryData({
        queryKey: providersKey(),
        queryFn: () => agentApi.providers(),
      });
      if (!current()) return;
      if (selected) return void openChat(newChat(selected));
      closeSheets();
      router.navigate("/settings/agents/new");
    }
    const requested = () =>
      void take().catch(() => {
        if (current()) host().notice({ tone: "error", title: "Couldn't open a new chat" });
      });
    requested();
    const subscription = shortcuts.addListener("request", requested);
    return () => {
      active = false;
      subscription.remove();
    };
  }, [signedIn, navigationKey, qc, owner]);
}

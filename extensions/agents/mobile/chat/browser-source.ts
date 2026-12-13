import {
  browserActivity,
  hasLiveBrowser,
  hasLiveBrowserActivity,
} from "../../client/agent-browser.ts";
import { useChats } from "../../client/chat-store.ts";
import { useIsFocused } from "expo-router";
import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { useShallow } from "zustand/react/shallow";

import { FAKE } from "@otter/otter-agents-mobile/extension-kit/core";
import { useChatAgent } from "./chat-agent.ts";

export function useBrowserSource(chatId: string) {
  const { convo, provider, id, label } = useChatAgent(chatId);
  const scripted = FAKE && provider?.kind === "openclaw" && !provider.liveBrowser;
  const { steps, done } = useChats(
    useShallow((s) => {
      const turns = s.conversations.find((c) => c.id === chatId)?.turns ?? [];
      if (scripted) {
        const count = turns.reduce(
          (total, turn) =>
            total +
            (turn.items ?? []).filter((item) => item.kind === "step" && item.step.kind === "web")
              .length,
          0,
        );
        return { steps: count, done: count };
      }
      return browserActivity(turns);
    }),
  );
  const running = useChats((s) => Boolean(s.runs[chatId]));
  const activity = steps + done;
  const liveProvider = provider?.liveBrowser ? id : null;
  const sessionId = liveProvider ? convo?.sessionId : undefined;
  const demo = scripted && activity > 0;
  return {
    provider: liveProvider,
    sessionId,
    activity,
    browsing: running && steps > done,
    demo,
    label,
    available: hasLiveBrowser({ liveBrowser: Boolean(liveProvider), sessionId, demo }),
    promoted: hasLiveBrowserActivity({
      liveBrowser: Boolean(liveProvider),
      sessionId,
      activity,
      demo,
    }),
  };
}

export function useBrowserVisible() {
  const focused = useIsFocused();
  const [foreground, setForeground] = useState(() => AppState.currentState !== "background");
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      setForeground(state !== "background");
    });
    return () => subscription.remove();
  }, []);
  return focused && foreground;
}

/** Whether this chat can open the live browser viewer (even when transcript browser activity is 0). */
export function useHasBrowser(chatId: string) {
  return useBrowserSource(chatId).available;
}

/** Whether to promote the floating "View browser" pill because this chat has browser activity. */
export function usePromotedBrowser(chatId: string) {
  return useBrowserSource(chatId).promoted;
}

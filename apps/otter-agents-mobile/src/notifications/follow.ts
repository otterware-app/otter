import { useAgentProviders } from "@otter/extension-agents/client/agent-providers";
import { useAgentNotificationsMode } from "@otter/extension-agents/client/agent-settings";
import { useChats } from "@otter/extension-agents/client/chat-store";
import {
  followTaps,
  localChat,
  localNotificationChat,
  localSession,
  pushPointer,
  pushShows,
  pushedChat,
  tapId,
  type PushFailure,
} from "@otter/extension-agents/client/notifications";
import { host } from "@otter/client/host";
import { pushTrigger, setAgentNotificationPolicy } from "@otter/mobile/notifications";
import {
  DEFAULT_ACTION_IDENTIFIER,
  addNotificationResponseReceivedListener,
  clearLastNotificationResponse,
  getLastNotificationResponse,
  type NotificationResponse,
} from "expo-notifications";
import { useRootNavigationState } from "expo-router";
import { useEffect } from "react";

import { FAKE } from "../core.ts";
import { cancelPendingOpen, openChat } from "../frame/navigation.ts";
import { deviceNotificationsEnabled, followDeviceRegistration } from "./device.ts";
import { followNotificationFaces } from "./faces.ts";
import { notificationsNative } from "./native.ts";

/** Installs the account's foreground policy and handles a tap when the router is ready. */
export function useFollowAgentNotifications(userId: string | null | undefined) {
  const owner = useChats((state) => state.owner);
  const navigationKey = useRootNavigationState()?.key;
  const { mode } = useAgentNotificationsMode();

  useEffect(() => {
    if (FAKE || userId === undefined) return;
    return followNotificationFaces(userId);
  }, [userId]);

  useEffect(() => {
    if (!userId || owner?.userId !== userId) return;
    const enabled = () =>
      useChats.getState().owner === owner && deviceNotificationsEnabled() && mode !== "off";
    setAgentNotificationPolicy({
      userId,
      owner: owner.id,
      enabled,
      present(notification) {
        const { watched, conversations } = useChats.getState();
        const push = pushTrigger(notification);
        const pointer = pushPointer(push?.payload?.otter, userId);
        const chat = localNotificationChat(notification.request.content.data, owner);
        const show =
          enabled() &&
          (push
            ? pointer !== null &&
              !pointer.resolved &&
              pushShows(
                pointer,
                mode ?? "all",
                conversations.find((chat) => chat.id === watched),
              )
            : chat !== null && chat !== watched);
        return {
          shouldShowBanner: show,
          shouldShowList: false,
          shouldPlaySound: show && pointer?.kind !== "finished",
          shouldSetBadge: false,
        };
      },
    });
    return () => setAgentNotificationPolicy(null);
  }, [userId, mode, owner]);

  useEffect(() => {
    if (!userId || owner?.userId !== userId || !navigationKey) return;
    const taps = followTaps({ open: openChat, failed: tapFailed, cancelOpen: cancelPendingOpen });
    const tapped = (response: NotificationResponse) => {
      if (
        useChats.getState().owner !== owner ||
        response.actionIdentifier !== DEFAULT_ACTION_IDENTIFIER
      )
        return;
      const { notification } = response;
      const data = notification.request.content.data;
      const metadata = pushTrigger(notification)?.payload?.otter ?? data?.otter;
      const pointer = pushPointer(metadata, userId);
      const chat = localNotificationChat(data, owner);
      if (!pointer && !chat) return;
      clearLastNotificationResponse();
      const id = tapId(notification.request.identifier, notification.date, metadata);
      if (pointer) taps.tap(id, () => pushedChat(pointer));
      else if (chat) taps.tap(id, () => localChat(chat, localSession(data)));
    };
    const subscription = addNotificationResponseReceivedListener(tapped);
    const last = getLastNotificationResponse();
    if (last) tapped(last);
    return () => {
      taps.stop();
      subscription.remove();
    };
  }, [userId, navigationKey, owner]);
}

/** The signed-in account's device registration and the alerts it has already seen. */
export function AgentNotificationDevice({ userId }: { userId: string }) {
  const providers = useAgentProviders().data?.providers;
  const connected = providers?.some((agent) => agent.status === "ready") ?? false;

  useEffect(() => {
    if (!FAKE) return followDeviceRegistration(userId, connected);
  }, [userId, connected]);

  useEffect(() => {
    if (FAKE) return;
    let last: string | null = null;
    function clear() {
      const { watched, conversations } = useChats.getState();
      const session = watched ? conversations.find((chat) => chat.id === watched)?.sessionId : null;
      if (session === last) return;
      last = session ?? null;
      if (session) void notificationsNative.clearSession(session).catch(report);
    }
    clear();
    return useChats.subscribe(clear);
  }, []);

  return null;
}

function tapFailed(failure: PushFailure, retry: () => void) {
  if (failure.failure === "failed") report(failure.error);
  host().notice({
    tone: "error",
    title: "Couldn't open the chat",
    body:
      failure.failure === "missing"
        ? "This notification isn't about a chat."
        : failure.failure === "timeout"
          ? "Your agent hasn't shared it yet."
          : "Your agent couldn't be reached.",
    ...(failure.failure !== "missing" && { action: { label: "Try again", run: retry } }),
  });
}

const report = (error: unknown) => console.warn("Agent notifications", error);

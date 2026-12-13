import { settingsApi } from "@otter/client/settings";
import { listen } from "@otter/client/bridge";
import { mailApi } from "@otter/extension-mail/client/api";
import { queryKeys } from "@otter/extension-mail/client/hooks";
import { useOtterAccount } from "@otter/client/otter-account";
import { showNotice } from "@otter/mobile/notices";
import { pushTrigger, setMailNotificationPolicy } from "@otter/mobile/notifications";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  addNotificationResponseReceivedListener,
  clearLastNotificationResponse,
  DEFAULT_ACTION_IDENTIFIER,
  getLastNotificationResponse,
  type Notification,
  type NotificationResponse,
} from "expo-notifications";
import { useRootNavigationState, useRouter } from "expo-router";
import { useEffect } from "react";
import { AppState } from "react-native";

import { benchmark, fake } from "../core.ts";
import { openNotificationInbox, openNotificationThread, setPlace } from "../frame/navigation.ts";
import { useMailboxes } from "@otter/extension-mail/mobile/mailboxes";
import { configureMailRefresh } from "./background-refresh.ts";
import { followReadAlerts } from "./clear-read-alerts.ts";
import { followMailDevice, pushMailboxes } from "./mail-device.ts";
import {
  createNotificationTapController,
  parseLocalMail,
  parsePushMail,
} from "./notification-tap.ts";

export const mailSettingsKey = ["settings:mail"];

let activeRetry: (() => Promise<boolean>) | null = null;

export function retryNotificationTap(): Promise<boolean> {
  return activeRetry ? activeRetry() : Promise.resolve(false);
}

export function useNotificationConnections(userId: string | undefined) {
  return useQuery({
    queryKey: ["notification-connections", userId],
    queryFn: mailApi.notificationConnections,
    enabled: !fake && Boolean(userId),
    refetchInterval: userId && !fake ? 15_000 : false,
  });
}

function pushMail(notification: Notification) {
  return parsePushMail({
    data: notification.request.content.data as Record<string, unknown> | undefined,
    payload: pushTrigger(notification)?.payload as Record<string, unknown> | undefined,
  });
}

function localMail(notification: Notification) {
  return parseLocalMail(notification.request.content.data as Record<string, unknown> | undefined);
}

export function useMailNotifications() {
  const queries = useQueryClient();
  const account = useOtterAccount();
  const userId = account?.user?.id;
  const mailboxes = useMailboxes();
  const connections = useNotificationConnections(userId);
  const settings = useQuery({
    queryKey: mailSettingsKey,
    queryFn: settingsApi.get,
    enabled: !benchmark,
  });
  const mode = settings.data?.notificationsMode;
  const router = useRouter();
  const navigationKey = useRootNavigationState()?.key;
  useEffect(() => {
    if (benchmark) return;
    return listen(
      "settings:changed",
      () => void queries.invalidateQueries({ queryKey: mailSettingsKey }),
    );
  }, [queries]);
  const wantRefresh =
    account && mailboxes.isSuccess
      ? Boolean(
          userId &&
          mailboxes.mailboxes.some(({ account, enabled }) => enabled && !account.signedOut),
        )
      : undefined;

  useEffect(() => {
    if (wantRefresh !== undefined) configureMailRefresh(wantRefresh);
  }, [wantRefresh]);
  const configuration =
    userId && mode && connections.data && mailboxes.isSuccess
      ? JSON.stringify({
          userId,
          mode,
          ...pushMailboxes(mailboxes.mailboxes, connections.data.connections),
        })
      : account && !userId
        ? null
        : undefined;
  const fakeEmails = fake
    ? mailboxes.mailboxes
        .filter(({ enabled }) => enabled)
        .map(({ account }) => account.email.toLowerCase())
        .join("\n")
    : "";

  useEffect(() => {
    if (fake || configuration === undefined) return;
    return followMailDevice(
      configuration ? (JSON.parse(configuration) as Parameters<typeof followMailDevice>[0]) : null,
    );
  }, [configuration]);

  useEffect(() => {
    if (!benchmark) return followReadAlerts();
  }, []);

  const { refetch } = connections;
  useEffect(() => {
    if (fake || !userId) return;
    const foreground = AppState.addEventListener("change", (state) => {
      if (state === "active") void refetch();
    });
    return () => foreground.remove();
  }, [userId, refetch]);

  useEffect(() => {
    if (benchmark) return;
    const configured = configuration
      ? (JSON.parse(configuration) as { mailboxes: string[] }).mailboxes
      : fakeEmails.split("\n");
    setMailNotificationPolicy((notification) => {
      const push = pushTrigger(notification);
      const incoming = pushMail(notification);
      const show =
        mode !== undefined &&
        mode !== "off" &&
        (push
          ? incoming?.userId === userId &&
            Boolean(incoming?.enriched) &&
            configured.includes(incoming?.email ?? "")
          : true);
      return {
        shouldShowBanner: show,
        shouldShowList: show,
        shouldPlaySound: show,
        shouldSetBadge: false,
      };
    });
    return () => setMailNotificationPolicy(null);
  }, [configuration, userId, mode, fakeEmails]);

  const ready = Boolean(account && !mailboxes.isPending && navigationKey);
  useEffect(() => {
    if (!ready || benchmark) return;
    const controller = createNotificationTapController({
      userId,
      listAccounts: mailApi.listAccounts,
      getMessage: mailApi.getMessage,
      onAccountsLoaded: (entries) => {
        queries.setQueryData(queryKeys.accounts(), entries);
      },
      clearLastResponse: clearLastNotificationResponse,
      setPlace,
      invalidateThread: (accountId, threadId) => {
        void queries.invalidateQueries({
          queryKey: ["gmail:thread", accountId, threadId],
          refetchType: "none",
        });
      },
      openThread: (target) => openNotificationThread(router, target),
      openInbox: openNotificationInbox,
      onNoMailboxes: () =>
        showNotice({
          title: "Mailbox unavailable",
          body: "That mailbox is no longer connected.",
          tone: "error",
        }),
      onError: (error) => console.warn("Couldn't open notification", error),
    });
    activeRetry = controller.retry;
    const open = (response: NotificationResponse, fromInitial = false) =>
      void controller.handle({
        id: response.notification.request.identifier,
        isDefaultAction: response.actionIdentifier === DEFAULT_ACTION_IDENTIFIER,
        fromInitial,
        push: pushMail(response.notification),
        local: localMail(response.notification),
      });
    const subscription = addNotificationResponseReceivedListener((response) => open(response));
    const last = getLastNotificationResponse();
    if (last) open(last, true);
    return () => {
      if (activeRetry === controller.retry) activeRetry = null;
      controller.dispose();
      subscription.remove();
    };
  }, [ready, userId, router, queries]);
}

import { lazy, useEffect, useMemo, type ComponentProps, type ComponentType } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { calendarAccounts } from "@otter/extension-calendar/ui/calendars";
import { useCalendarPreferences } from "@otter/extension-calendar/ui/preferences";
import { isBlank, loadChat, useChats } from "@otter/extension-agents/client/chat-store";
import { messagesQuery } from "@otter/extension-mail/client/hooks";
import { prefetchCalendar } from "@otter/extension-calendar/ui/api";
import type { MailAccount } from "@otter/extension-mail/client/types";
import { ALL_MAIL_LABEL_ID } from "@otter/extension-mail/client/label-names";

// oxlint-disable-next-line typescript/no-explicit-any -- any view's props: ComponentProps reads them back
function preloadable<T extends ComponentType<any>>(loader: () => Promise<{ default: T }>) {
  let resolved: T | null = null;
  let pending: Promise<{ default: T }> | null = null;
  const preload = () => {
    if (resolved) return Promise.resolve({ default: resolved });
    return (pending ??= loader()
      .then((m) => {
        resolved = m.default;
        return m;
      })
      .catch((error: unknown) => {
        pending = null;
        throw error;
      }));
  };
  const Lazy = lazy(preload);
  const Component = (props: ComponentProps<T>) => {
    const Target = (resolved ?? Lazy) as ComponentType<ComponentProps<T>>;
    return <Target {...props} />;
  };
  return Object.assign(Component, { preload });
}

export const NewMessageView = preloadable(() =>
  import("@otter/extension-mail/ui/compose/new-message").then((m) => ({
    default: m.NewMessageView,
  })),
);
export const SettingsPage = preloadable(() =>
  import("../settings/settings-page").then((m) => ({ default: m.SettingsPage })),
);
export const SettingsNav = preloadable(() =>
  import("../settings/settings-nav").then((m) => ({ default: m.SettingsNav })),
);

export function useHomePreload(accounts: MailAccount[], ready: boolean) {
  const firstRealAccountId = accounts[0]?.id;
  const warmQc = useQueryClient();
  const off = useCalendarPreferences().off;
  const calendars = useMemo(
    () => calendarAccounts(accounts, off).map((a) => a.id),
    [accounts, off],
  );
  useEffect(() => {
    if (!ready) return;
    const dataTimer = setTimeout(() => {
      if (firstRealAccountId) {
        void warmQc.prefetchInfiniteQuery(messagesQuery(firstRealAccountId, "SENT"));
        void warmQc.prefetchInfiniteQuery(messagesQuery(firstRealAccountId, ALL_MAIL_LABEL_ID));
      }

      if (calendars.length) void prefetchCalendar(warmQc, calendars).catch(() => {});
      const topChats = useChats
        .getState()
        .conversations.filter((c) => !c.loaded && !isBlank(c))
        .slice(0, 4);

      for (const chat of topChats) void loadChat(chat.id).catch(() => {});
    }, 1_100);
    const chunkTimer = setTimeout(() => {
      void Promise.allSettled([
        NewMessageView.preload(),
        import("../editor/rich-text"),
        SettingsPage.preload(),
        SettingsNav.preload(),
      ]);
    }, 900);
    return () => {
      clearTimeout(dataTimer);
      clearTimeout(chunkTimer);
    };
  }, [ready, firstRealAccountId, calendars, warmQc]);
}

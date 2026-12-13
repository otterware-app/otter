import { startSyncedPreferences } from "@otter/client/preferences";
import { useExternalMailChanges, useWriteFailureToasts } from "@otter/extension-mail/client/hooks";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { phoneQueryClient } from "@otter/mobile/queries";
import { Spinner } from "@otter/ui-native/components/spinner";
import { useGlassStackOptions } from "@otter/ui-native/navigation";
import { useTheme } from "@otter/ui-native/theme";
import * as Sentry from "@sentry/react-native";
import { QueryClientProvider } from "@tanstack/react-query";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { Suspense, use, useEffect } from "react";
import { View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";

import { coreStarted, errorReportsAvailable } from "../core.ts";
import { MailNotices } from "../frame/mail-notices.tsx";
import { useFollowNavigation } from "../frame/navigation.ts";
import { useMailboxes } from "@otter/extension-mail/mobile/mailboxes";
import { useFollowTranslationSettings } from "@otter/extension-mail/mobile/translation";
import { useMailNotifications } from "../notifications/use-mail-notifications.ts";
import { followColorScheme } from "@otter/mobile/settings/general";

export { ErrorBoundary } from "expo-router";

// A link that opens Compose on launch opens it over the mail.
export const unstable_settings = { anchor: "index" };

const queryClient = phoneQueryClient();

// What was touched, as breadcrumbs for error reports.
export default errorReportsAvailable ? Sentry.wrap(RootLayout) : RootLayout;

function RootLayout() {
  const theme = useTheme();
  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: theme.colors.canvas }}>
      <QueryClientProvider client={queryClient}>
        <Suspense fallback={<Starting />}>
          <MailStack />
        </Suspense>
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}

function Starting() {
  return (
    <View style={{ flex: 1, justifyContent: "center" }}>
      <Spinner />
    </View>
  );
}

/** No mailbox yet, the welcome alone; with one, the mail and what opens over it. */
function MailStack() {
  use(coreStarted);
  const theme = useTheme();
  const stackOptions = useGlassStackOptions();
  useFollowNavigation();
  useExternalMailChanges();
  useFollowTranslationSettings();
  useMailNotifications();
  useWriteFailureToasts();
  useEffect(() => followColorScheme(), []);
  useEffect(() => startSyncedPreferences(), []);
  const { mailboxes, data, error } = useMailboxes();
  if (!data) {
    if (!error) return <Starting />;
    return (
      <View style={{ flex: 1, justifyContent: "center", paddingHorizontal: 24 }}>
        <EmptyState icon="envelope" title="Couldn't load mailboxes" description={error.message} />
      </View>
    );
  }
  const hasMailboxes = mailboxes.length > 0;
  const base = theme.scheme === "dark" ? DarkTheme : DefaultTheme;
  return (
    <ThemeProvider
      value={{
        ...base,
        colors: {
          ...base.colors,
          primary: theme.colors.foreground,
          background: theme.colors.canvas,
          card: theme.colors.canvas,
          text: theme.colors.foreground,
          border: theme.colors.border,
          notification: theme.colors.primary,
        },
      }}
    >
      <StatusBar />
      <Stack screenOptions={stackOptions}>
        <Stack.Protected guard={!hasMailboxes}>
          <Stack.Screen name="welcome" options={{ headerShown: false }} />
        </Stack.Protected>
        <Stack.Protected guard={hasMailboxes}>
          <Stack.Screen name="index" />
          <Stack.Screen name="thread" />
          <Stack.Screen name="open" options={{ headerShown: false, animation: "none" }} />
          <Stack.Screen name="search" options={{ presentation: "modal", headerShown: false }} />
          <Stack.Screen name="compose" options={{ presentation: "modal", title: "New message" }} />
          <Stack.Screen name="settings" options={{ presentation: "modal", headerShown: false }} />
        </Stack.Protected>
      </Stack>
      <MailNotices />
    </ThemeProvider>
  );
}

import { useGlassStackOptions } from "@otter/ui-native/navigation";
import { Stack } from "expo-router";

export const unstable_settings = { anchor: "index" };

export default function SettingsLayout() {
  const stackOptions = useGlassStackOptions();
  return (
    <Stack screenOptions={stackOptions}>
      <Stack.Screen name="index" options={{ title: "Settings" }} />
      <Stack.Screen name="mail" options={{ title: "Mail" }} />
      <Stack.Screen name="mailboxes" options={{ title: "Mailboxes" }} />
      <Stack.Screen name="mailbox" options={{ title: "Account" }} />
      <Stack.Screen name="shared-mailbox" options={{ title: "Add shared mailbox" }} />
      <Stack.Screen name="add-account" options={{ title: "Add account" }} />
      <Stack.Screen name="languages" options={{ title: "Languages I read" }} />
      <Stack.Screen name="licenses" options={{ title: "Open-source licenses" }} />
      <Stack.Screen name="account" options={{ title: "Otter account" }} />
    </Stack>
  );
}

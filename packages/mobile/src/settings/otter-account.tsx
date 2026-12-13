import { agoText } from "@otter/client/relative-time";
import { otterApi, useOtterAccount } from "@otter/client/otter-account";
import type { OtterDevice } from "@otter/contracts";
import { Avatar } from "@otter/ui-native/components/avatar";
import { Icon } from "@otter/ui-native/components/icon";
import {
  SettingsButton,
  SettingsCell,
  SettingsPage,
  SettingsRow,
  SettingsSection,
} from "@otter/ui-native/components/settings";
import { Text } from "@otter/ui-native/components/text";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ActionSheetIOS, Alert, Pressable, View } from "react-native";

const DEVICES_KEY = ["otter:devices"];

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Settings' first row, as the Apple Account's in iOS Settings: who you are, to the account's page. */
export function OtterAccountRow({ onPress }: { onPress: () => void }) {
  const user = useOtterAccount()?.user;
  const name = user?.name || user?.email || "Otter account";
  return (
    <SettingsSection>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={user ? `${name}, ${user.email}` : "Otter account, not signed in"}
        style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1, paddingVertical: 8 })}
      >
        <SettingsCell>
          <Avatar
            size={38}
            source={user?.picture}
            initials={Array.from(user ? name : "O")[0].toUpperCase()}
          />
          <View style={{ flex: 1, gap: 1 }}>
            <Text size="base" weight="medium" numberOfLines={1}>
              {name}
            </Text>
            <Text size="sm" color="mutedForeground" numberOfLines={1}>
              {user ? (user.name ? user.email : "Otter account") : "Sign in to sync your settings"}
            </Text>
          </View>
          <Icon name="chevron.right" size={13} weight="semibold" color="faintForeground" />
        </SettingsCell>
      </Pressable>
    </SettingsSection>
  );
}

/** The Otter account's page: who you are (or signing in), your devices, sign out, delete. */
export function OtterAccountScreen() {
  const user = useOtterAccount()?.user;
  if (!user) return <SignIn />;
  return (
    <SettingsPage>
      <SettingsSection footer="Your accounts, agents, chats and settings sync to all your devices.">
        <SettingsRow title="Signed in as" icon="person.crop.circle" value={user.email} />
      </SettingsSection>
      <Devices />
      <SettingsSection>
        <SettingsButton title="Sign out" onPress={confirmSignOut} />
      </SettingsSection>
      <SettingsSection footer="Deletes your agents, chats and settings everywhere. Your mail stays with your provider.">
        <SettingsButton title="Delete Otter account…" destructive onPress={confirmDelete} />
      </SettingsSection>
    </SettingsPage>
  );
}

function SignIn() {
  const [busy, setBusy] = useState(false);
  const signIn = async () => {
    setBusy(true);
    try {
      await otterApi.signIn();
    } catch (error) {
      Alert.alert("Couldn't sign in", errorText(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsPage>
      <SettingsSection footer="Sync your accounts and settings to all your devices.">
        <SettingsButton
          title={busy ? "Signing in…" : "Sign in with Google"}
          disabled={busy}
          onPress={() => void signIn()}
        />
        {busy ? (
          <SettingsButton title="Cancel" onPress={() => void otterApi.cancelSignIn()} />
        ) : null}
      </SettingsSection>
    </SettingsPage>
  );
}

function confirmSignOut() {
  ActionSheetIOS.showActionSheetWithOptions(
    {
      title: "Sign out of Otter?",
      message: "Your other devices stay signed in.",
      options: ["Sign out", "Cancel"],
      destructiveButtonIndex: 0,
      cancelButtonIndex: 1,
    },
    (index) => {
      if (index !== 0) return;
      otterApi
        .signOut()
        .catch((error: unknown) => Alert.alert("Couldn't sign out", errorText(error)));
    },
  );
}

function confirmDelete() {
  ActionSheetIOS.showActionSheetWithOptions(
    {
      title: "Delete your Otter account?",
      message: "Signs out every device. This can't be undone.",
      options: ["Delete account", "Cancel"],
      destructiveButtonIndex: 0,
      cancelButtonIndex: 1,
    },
    (index) => {
      if (index !== 0) return;
      otterApi
        .deleteAccount()
        .catch((error: unknown) => Alert.alert("Couldn't delete the account", errorText(error)));
    },
  );
}

/** Where the account is signed in: this iPhone first, the others to sign out. */
function Devices() {
  const qc = useQueryClient();
  const devices = useQuery({ queryKey: DEVICES_KEY, queryFn: otterApi.listDevices, retry: false });
  const signOutDevice = useMutation({
    mutationFn: (device: OtterDevice) => otterApi.signOutDevice(device.token),
    onSuccess: () => void qc.invalidateQueries({ queryKey: DEVICES_KEY }),
    onError: (error) => Alert.alert("Couldn't sign that device out", errorText(error)),
  });
  const [now] = useState(Date.now);
  const confirm = (device: OtterDevice) =>
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: `Sign out ${device.name}?`,
        options: ["Sign out", "Cancel"],
        destructiveButtonIndex: 0,
        cancelButtonIndex: 1,
      },
      (index) => {
        if (index === 0) signOutDevice.mutate(device);
      },
    );
  return (
    <SettingsSection
      title="Devices"
      footer={devices.isError ? errorText(devices.error) : undefined}
    >
      {devices.data ? (
        [...devices.data]
          .sort((a, b) => Number(b.current) - Number(a.current) || b.lastActiveAt - a.lastActiveAt)
          .map((device) => (
            <SettingsRow
              key={device.token}
              title={device.name}
              icon="laptopcomputer.and.iphone"
              value={device.current ? "This iPhone" : `Active ${agoText(device.lastActiveAt, now)}`}
              chevron={false}
              onPress={device.current ? undefined : () => confirm(device)}
              accessibilityHint={device.current ? undefined : "Signs this device out"}
            />
          ))
      ) : (
        <SettingsRow
          title={devices.isError ? "Couldn't load your devices" : "Loading devices…"}
          icon="laptopcomputer.and.iphone"
          tone="mutedForeground"
        />
      )}
    </SettingsSection>
  );
}

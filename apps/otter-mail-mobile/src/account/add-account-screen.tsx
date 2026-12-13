import { mailApi } from "@otter/extension-mail/client/api";
import { useAddAccount, useMailProviders } from "@otter/extension-mail/client/hooks";
import {
  SettingsButton,
  SettingsPage,
  SettingsRow,
  SettingsSection,
} from "@otter/ui-native/components/settings";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";

import { GmailMark, MicrosoftMark } from "../settings/provider-mark.tsx";
import { ImapForm } from "./imap-form.tsx";

/** Settings › Add account: Google, Microsoft or a mail server; signing in adds its mailbox. */
export function AddAccountScreen() {
  const router = useRouter();
  const { data: providers } = useMailProviders();
  const gmail = useAddAccount();
  const outlook = useAddAccount("outlook");
  const [addingImap, setAddingImap] = useState(false);
  const busy = gmail.isPending || outlook.isPending;

  const signIn = (provider: "gmail" | "outlook") =>
    (provider === "gmail" ? gmail : outlook).mutate(undefined, {
      onSuccess: (account) => {
        if (account) router.back();
      },
      onError: (error) =>
        Alert.alert("Couldn't sign in", error instanceof Error ? error.message : String(error)),
    });

  return (
    <SettingsPage keyboardShouldPersistTaps="handled">
      {addingImap ? (
        <ImapForm onDone={() => router.back()} />
      ) : (
        <SettingsSection footer="Other mail, iCloud's too, signs in with its server's settings.">
          <SettingsRow
            icon={<GmailMark />}
            title="Google"
            chevron={false}
            onPress={busy ? undefined : () => signIn("gmail")}
          />
          {providers?.outlook ? (
            <SettingsRow
              icon={<MicrosoftMark />}
              title="Microsoft"
              chevron={false}
              onPress={busy ? undefined : () => signIn("outlook")}
            />
          ) : null}
          <SettingsRow
            icon="envelope.badge"
            title="Other mail (IMAP)"
            onPress={busy ? undefined : () => setAddingImap(true)}
          />
          {busy ? (
            <SettingsButton
              title="Cancel sign-in"
              onPress={() => void mailApi.cancelAddAccount()}
            />
          ) : null}
        </SettingsSection>
      )}
    </SettingsPage>
  );
}

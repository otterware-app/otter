import { useAccounts } from "@otter/extension-mail/client/hooks";
import { useSharedFolders, useSharedMailbox } from "@otter/extension-mail/client/shared-mailboxes";
import type { MailAccount } from "@otter/extension-mail/client/types";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import {
  SettingsButton,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from "@otter/ui-native/components/settings";
import { SettingsField } from "@otter/ui-native/components/settings-field";
import { Text } from "@otter/ui-native/components/text";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Alert } from "react-native";

import { setMailboxArrangement, useMailboxArrangement } from "./preferences.ts";

export function SharedMailboxScreen() {
  const { account } = useLocalSearchParams<{ account: string }>();
  const parent = useAccounts().data?.find((item) => item.id === account);
  if (!parent || parent.signedOut || parent.capabilities?.sharing !== "mailboxes")
    return <EmptyState title="Mailbox unavailable" icon="tray" />;
  return <AddSharedMailbox key={account} account={parent} />;
}

function AddSharedMailbox({ account }: { account: MailAccount }) {
  const router = useRouter();
  const arrangement = useMailboxArrangement();
  const { signIn, email, setEmail, results, busy, error, find, add } = useSharedMailbox(
    account,
    (added) => {
      if (arrangement.off.includes(added.id))
        setMailboxArrangement({
          ...arrangement,
          off: arrangement.off.filter((id) => id !== added.id),
        });
      router.back();
    },
  );

  return (
    <SettingsPage keyboardShouldPersistTaps="handled">
      <SettingsSection
        title={`Open through ${account.email}`}
        footer="You need Full Access to open a mailbox. Exchange checks sending permission separately."
      >
        <SettingsField placeholder="Mailbox address" value={email} onChangeText={setEmail} />
        {signIn.isPending ? (
          <SettingsButton title="Cancel sign-in" onPress={() => void signIn.cancel()} />
        ) : (
          <SettingsButton
            title={busy === "add" ? "Adding…" : "Add mailbox"}
            disabled={!!busy || !email.trim()}
            onPress={() => void add()}
          />
        )}
      </SettingsSection>
      {error ? (
        <Text color="error" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
      <SettingsSection
        title="Microsoft 365 directory"
        footer={
          results && !results.mailboxes.length
            ? results.pageToken
              ? "No accessible mailboxes on this page."
              : "No additional mailboxes found. You can still enter an address."
            : "Checks up to 20 people at a time. Microsoft may ask for permission to read basic profiles."
        }
      >
        {results?.mailboxes.map((item) => (
          <SettingsRow
            key={item.userId}
            title={item.email}
            value={item.name === item.email ? undefined : item.name}
            chevron={false}
            tone={email === item.email ? "primary" : undefined}
            onPress={busy ? undefined : () => setEmail(item.email)}
          />
        ))}
        {(!results || results.pageToken) && (
          <SettingsButton
            title={busy === "search" ? "Checking…" : results ? "Check next 20" : "Find mailboxes"}
            disabled={!!busy}
            onPress={() => void find(results?.pageToken)}
          />
        )}
      </SettingsSection>
    </SettingsPage>
  );
}

export function SharedFolders({ account }: { account: MailAccount }) {
  const { results, busy, change, paths, selected } = useSharedFolders(account, (message) =>
    Alert.alert("Couldn’t update shared folders", message),
  );
  return (
    <SettingsSection
      title="Shared folders"
      footer={
        results && !paths.size
          ? "This server didn’t list any shared folders."
          : "Selected folders sync under this mailbox on this iPhone."
      }
    >
      <SettingsButton
        title={busy ? "Checking…" : "Find folders"}
        disabled={busy}
        onPress={() => void change()}
      />
      {[...paths].map((path) =>
        results?.some((folder) => folder.path === path && folder.included) &&
        !selected.includes(path) ? (
          <SettingsRow key={path} title={path} value="Already synced" />
        ) : (
          <SettingsSwitchRow
            key={path}
            title={path}
            value={selected.includes(path)}
            disabled={busy}
            onValueChange={() => void change(path)}
          />
        ),
      )}
    </SettingsSection>
  );
}

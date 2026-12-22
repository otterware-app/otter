import {
  ACCOUNT_COLOR_PALETTE,
  getAccountColor,
  getAccountDisplayName,
} from "@otter/client/account-style";
import { signatureFor, withAliasMailbox } from "@otter/extension-mail/client/alias-mailboxes";
import { mailServerName, signInAgain } from "@otter/extension-mail/client/capabilities";
import {
  useAddAccount,
  useRemoveAccount,
  useSignInImap,
  useUpdateAccount,
} from "@otter/extension-mail/client/hooks";
import type { MailAccount } from "@otter/extension-mail/client/types";
import { Button } from "@otter/ui-native/components/button";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { SettingsField } from "@otter/ui-native/components/settings-field";
import {
  SettingsButton,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from "@otter/ui-native/components/settings";
import { Text } from "@otter/ui-native/components/text";
import { typeStyle, useTheme } from "@otter/ui-native/theme";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Alert, Pressable, TextInput, View } from "react-native";

import { htmlToPlain, plainToHtml } from "@otter/extension-mail/mobile/compose-text";
import { mailFailure } from "@otter/extension-mail/mobile/mail-actions";
import { useMailboxes, type Mailbox } from "@otter/extension-mail/mobile/mailboxes";
import { MailboxNotifications } from "../notifications/mailbox-notifications.tsx";
import { setMailboxArrangement, useMailboxArrangement } from "./preferences.ts";
import { SharedFolders } from "./shared-mailboxes.tsx";
import { ProviderMark } from "./provider-mark.tsx";

export function MailboxSettingsScreen() {
  const { account } = useLocalSearchParams<{ account: string }>();
  const { mailboxes } = useMailboxes();
  const mailbox = mailboxes.find(({ look }) => look.id === account);
  if (!mailbox) return <EmptyState title="Mailbox unavailable" icon="tray" />;
  return <MailboxSettings key={account} mailbox={mailbox} mailboxes={mailboxes} />;
}

function useMailboxForm({ account, look, alias }: Mailbox) {
  const updates = useUpdateAccount();
  const saved = {
    name: getAccountDisplayName(look),
    signature: htmlToPlain(signatureFor(account, alias) ?? ""),
    color: getAccountColor(look),
  };
  const [name, setName] = useState(saved.name);
  const [signature, setSignature] = useState(saved.signature);
  const [color, setColor] = useState(saved.color);
  const signatureChanged = signature !== saved.signature;
  const dirty = name !== saved.name || color !== saved.color || signatureChanged;

  function save() {
    const signatureHtml = signature.trim() ? plainToHtml(signature) : "";
    const look = { color, ...(signatureChanged && { signature: signatureHtml }) };
    const values = alias
      ? { aliasMailboxes: withAliasMailbox(account, alias, { name: name.trim(), ...look }) }
      : { displayName: name.trim(), ...look };
    updates.mutate({ accountId: account.id, ...values }, { onError: mailFailure });
  }

  return {
    name,
    setName,
    signature,
    setSignature,
    color,
    setColor,
    dirty,
    save,
    saving: updates.isPending,
    showsSaved: updates.isSuccess && !dirty,
  };
}

function useMailboxOrder({ account, look, alias }: Mailbox, mailboxes: Mailbox[]) {
  const arrangement = useMailboxArrangement();
  const ids = mailboxes
    .filter((entry) => (alias ? entry.account.id === account.id && entry.alias : !entry.alias))
    .map(({ look }) => look.id);
  const index = ids.indexOf(look.id);

  function moveTo(next: number) {
    const order = ids.slice();
    [order[index], order[next]] = [order[next], order[index]];
    setMailboxArrangement({
      ...arrangement,
      order: [...arrangement.order.filter((id) => !ids.includes(id)), ...order],
    });
  }

  return {
    moveUp: index > 0 ? () => moveTo(index - 1) : undefined,
    moveDown: index < ids.length - 1 ? () => moveTo(index + 1) : undefined,
  };
}

function useShowLocked({ account, look, alias }: Mailbox, mailboxes: Mailbox[]) {
  const { off } = useMailboxArrangement();
  if (alias) return off.includes(account.id);
  const shown = mailboxes.filter((entry) => !entry.alias && entry.enabled);
  return !off.includes(look.id) && shown.length === 1;
}

function MailboxSettings({ mailbox, mailboxes }: { mailbox: Mailbox; mailboxes: Mailbox[] }) {
  const { account, look, alias } = mailbox;
  const router = useRouter();
  const theme = useTheme();
  const form = useMailboxForm(mailbox);
  const { moveUp, moveDown } = useMailboxOrder(mailbox, mailboxes);
  const locked = useShowLocked(mailbox, mailboxes);
  const shared = mailboxes.filter((item) => !item.alias && item.account.sharedVia === account.id);
  const parent = account.sharedVia;
  const hasOwnSignIn = !alias && !parent;

  return (
    <SettingsPage keyboardShouldPersistTaps="handled">
      <Stack.Screen options={{ title: getAccountDisplayName(look) }} />
      <SettingsSection
        footer={
          parent ? "Turn off to hide this mailbox and pause sync on all your devices." : undefined
        }
      >
        <SettingsRow
          icon={<ProviderMark account={account} />}
          title={mailServerName(account)}
          value={look.email}
        />
        {parent && (
          <SettingsRow
            title="Sign-in"
            value={parent}
            onPress={() =>
              router.push({ pathname: "/settings/mailbox", params: { account: parent } })
            }
          />
        )}
        {hasOwnSignIn ? null : <ShowSwitch mailbox={mailbox} locked={locked} />}
      </SettingsSection>
      {hasOwnSignIn ? <AccountSections mailbox={mailbox} shared={shared} locked={locked} /> : null}
      <SettingsSection title="Mailbox">
        <SettingsField placeholder="Mailbox name" value={form.name} onChangeText={form.setName} />
        <View style={{ flexDirection: "row", flexWrap: "wrap", padding: 10, gap: 5 }}>
          {ACCOUNT_COLOR_PALETTE.map((swatch) => (
            <Pressable
              key={swatch}
              accessibilityRole="radio"
              accessibilityState={{ selected: form.color === swatch }}
              accessibilityLabel={colorNames[swatch]}
              onPress={() => form.setColor(swatch)}
              style={{ width: 43, height: 43, alignItems: "center", justifyContent: "center" }}
            >
              <View
                style={{
                  width: 29,
                  height: 29,
                  borderRadius: 15,
                  backgroundColor: swatch,
                  borderWidth: form.color === swatch ? 2 : 0,
                  borderColor: theme.colors.foreground,
                }}
              />
            </Pressable>
          ))}
        </View>
        {moveUp && <SettingsButton title="Move up" onPress={moveUp} />}
        {moveDown && <SettingsButton title="Move down" onPress={moveDown} />}
      </SettingsSection>
      <SettingsSection title="Signature">
        <TextInput
          accessibilityLabel="Signature"
          placeholder="Signature"
          placeholderTextColor={theme.colors.mutedForeground}
          value={form.signature}
          onChangeText={form.setSignature}
          multiline
          style={[
            typeStyle(theme, "base", "regular"),
            { minHeight: 92, padding: 15, color: theme.colors.foreground },
          ]}
        />
      </SettingsSection>
      <Button
        title={form.saving ? "Saving…" : "Save"}
        disabled={!form.dirty || form.saving}
        onPress={form.save}
      />
      {form.showsSaved && (
        <Text color="mutedForeground" size="sm" accessibilityLiveRegion="polite">
          Saved
        </Text>
      )}
      {alias ? null : <RemoveSection account={account} hasShared={shared.length > 0} />}
    </SettingsPage>
  );
}

function AccountSections({
  mailbox,
  shared,
  locked,
}: {
  mailbox: Mailbox;
  shared: Mailbox[];
  locked: boolean;
}) {
  const router = useRouter();
  const { account } = mailbox;
  const sharing = account.capabilities?.sharing;
  const sharesFolders = sharing === "folders" || !!account.sharedFolders?.length;
  return (
    <>
      <SignInSection account={account} />
      <SettingsSection title="Services" footer="Off, its mail isn't synced on any device.">
        <ShowSwitch mailbox={mailbox} locked={locked} title="Mail" icon="envelope" />
      </SettingsSection>
      {!account.signedOut && sharing === "mailboxes" && (
        <SettingsSection
          title="Shared mailboxes"
          footer="Shared mailboxes use this sign-in on this iPhone."
        >
          {shared.map(({ account: child }) => (
            <SettingsRow
              key={child.id}
              title={child.email}
              onPress={() =>
                router.push({ pathname: "/settings/mailbox", params: { account: child.id } })
              }
            />
          ))}
          <SettingsRow
            title="Add shared mailbox"
            icon="plus"
            onPress={() =>
              router.push({ pathname: "/settings/shared-mailbox", params: { account: account.id } })
            }
          />
        </SettingsSection>
      )}
      {!account.signedOut && sharesFolders && <SharedFolders account={account} />}
      <MailboxNotifications account={account} />
    </>
  );
}

/** Whether the mailbox is shown: an account's is its Mail service, on every device. */
function ShowSwitch({
  mailbox,
  locked,
  title = "Show mailbox",
  icon,
}: {
  mailbox: Mailbox;
  locked: boolean;
  title?: string;
  icon?: "envelope";
}) {
  const arrangement = useMailboxArrangement();
  const id = mailbox.look.id;
  return (
    <SettingsSwitchRow
      title={title}
      icon={icon}
      value={mailbox.enabled}
      disabled={locked}
      onValueChange={(show) =>
        setMailboxArrangement({
          ...arrangement,
          off: show ? arrangement.off.filter((off) => off !== id) : [...arrangement.off, id],
        })
      }
    />
  );
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Whether this iPhone is signed in to the account, and signing in again: OAuth, or its password. */
function SignInSection({ account }: { account: MailAccount }) {
  const gmail = useAddAccount();
  const outlook = useAddAccount("outlook");
  const imap = useSignInImap();
  const [password, setPassword] = useState<string | null>(null);
  const busy = gmail.isPending || outlook.isPending || imap.isPending;
  const onError = (error: unknown) => Alert.alert("Couldn't sign in", errorText(error));

  const signIn = () => {
    if (account.provider === "imap") setPassword("");
    else
      (account.provider === "outlook" ? outlook : gmail).mutate(signInAgain(account), { onError });
  };

  return (
    <SettingsSection title="Sign-in">
      <SettingsRow
        icon={account.signedOut ? "exclamationmark.triangle" : "checkmark.circle"}
        title="Status"
        value={account.signedOut ? "Signed out" : "Signed in"}
        chevron={false}
      />
      {password === null ? (
        <SettingsButton
          title={busy ? "Signing in…" : account.signedOut ? "Sign in" : "Sign in again"}
          disabled={busy}
          onPress={signIn}
        />
      ) : (
        <>
          <SettingsField
            placeholder="Password"
            value={password}
            onChangeText={setPassword}
            secret
          />
          <SettingsButton
            title={imap.isPending ? "Checking…" : "Sign in"}
            disabled={!password || imap.isPending}
            onPress={() =>
              imap.mutate(
                { accountId: account.id, password },
                { onSuccess: () => setPassword(null), onError },
              )
            }
          />
          <SettingsButton
            title="Cancel"
            disabled={imap.isPending}
            onPress={() => setPassword(null)}
          />
        </>
      )}
    </SettingsSection>
  );
}

function RemoveSection({ account, hasShared }: { account: MailAccount; hasShared: boolean }) {
  const title = account.sharedVia ? "Remove shared mailbox" : "Remove account";
  const footer = account.sharedVia
    ? `Removes this mailbox from this iPhone. You’ll stay signed in to ${account.sharedVia}.`
    : "Removes it from Otter on all your devices. Your mail stays with your provider.";
  const router = useRouter();
  const remove = useRemoveAccount();
  return (
    <SettingsSection footer={footer}>
      <SettingsButton
        title={title}
        destructive
        disabled={remove.isPending}
        onPress={() =>
          Alert.alert(
            `${title}?`,
            hasShared
              ? `Removing ${account.email} also removes its shared mailboxes from this iPhone.`
              : account.email,
            [
              { text: "Cancel", style: "cancel" },
              {
                text: "Remove",
                style: "destructive",
                onPress: () =>
                  remove.mutate(account.id, {
                    onSuccess: () => router.back(),
                    onError: (error) =>
                      Alert.alert("Couldn't remove the account", errorText(error)),
                  }),
              },
            ],
          )
        }
      />
    </SettingsSection>
  );
}

const colorNames: Record<string, string> = {
  "#ff3b30": "Red",
  "#ff9500": "Orange",
  "#ffcc00": "Yellow",
  "#34c759": "Green",
  "#00c7be": "Teal",
  "#007aff": "Blue",
  "#5856d6": "Indigo",
  "#af52de": "Purple",
  "#ff2d55": "Pink",
  "#a2845e": "Brown",
};

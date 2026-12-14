import { getAccountDisplayName } from "@otter/client/account-style";
import { memberName } from "@otter/extension-mail/client/custom-mailboxes";
import {
  SettingsPage,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from "@otter/ui-native/components/settings";
import { useRouter } from "expo-router";

import { MailboxAvatar } from "../frame/mail-places.tsx";
import { useMailboxes, type Mailbox } from "@otter/extension-mail/mobile/mailboxes";
import { setMailboxArrangement, useMailboxArrangement } from "./preferences.ts";
import { ProviderMark } from "./provider-mark.tsx";

export function MailboxSettingsRow({ mailbox, off = "Off" }: { mailbox: Mailbox; off?: string }) {
  const { look, enabled, account, alias } = mailbox;
  const router = useRouter();
  const status = account.signedOut ? "Signed out" : !enabled ? off : undefined;
  return (
    <SettingsRow
      icon={<MailboxAvatar mailbox={look} size={22} />}
      mark={alias ? undefined : <ProviderMark account={account} size={14} />}
      title={getAccountDisplayName(look)}
      value={status ?? (account.sharedVia ? "Shared" : undefined)}
      onPress={() => router.push({ pathname: "/settings/mailbox", params: { account: look.id } })}
    />
  );
}

export function MailboxesScreen() {
  const { mailboxes, customs } = useMailboxes();
  const arrangement = useMailboxArrangement();
  return (
    <SettingsPage>
      <SettingsSection>
        {mailboxes.map((mailbox) => (
          <MailboxSettingsRow key={mailbox.look.id} mailbox={mailbox} />
        ))}
      </SettingsSection>
      {customs.length > 0 ? (
        <SettingsSection title="Custom mailboxes" footer="Edit them on the Mac or the web.">
          {customs.map(({ look, custom, members, enabled }) => (
            <SettingsSwitchRow
              key={look.id}
              icon={<MailboxAvatar mailbox={look} size={22} />}
              title={getAccountDisplayName(look)}
              description={
                custom.mailboxes === "all"
                  ? "Every mailbox"
                  : members.map(memberName).join(", ") || "None on this iPhone"
              }
              value={enabled}
              onValueChange={(on) =>
                setMailboxArrangement({
                  ...arrangement,
                  off: on
                    ? arrangement.off.filter((id) => id !== look.id)
                    : [...arrangement.off, look.id],
                })
              }
            />
          ))}
        </SettingsSection>
      ) : null}
    </SettingsPage>
  );
}

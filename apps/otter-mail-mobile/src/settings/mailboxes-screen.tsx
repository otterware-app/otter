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
import { useMailboxes } from "@otter/extension-mail/mobile/mailboxes";
import { setMailboxArrangement, useMailboxArrangement } from "./preferences.ts";
import { ProviderMark } from "./provider-mark.tsx";

export function MailboxesScreen() {
  const { mailboxes, customs } = useMailboxes();
  const arrangement = useMailboxArrangement();
  const router = useRouter();
  return (
    <SettingsPage>
      <SettingsSection>
        {mailboxes.map(({ look, enabled, account, alias }) => (
          <SettingsRow
            key={look.id}
            icon={<MailboxAvatar mailbox={look} size={22} />}
            mark={alias ? undefined : <ProviderMark account={account} size={14} />}
            title={getAccountDisplayName(look)}
            value={account.signedOut ? "Signed out" : enabled ? undefined : "Off"}
            onPress={() =>
              router.push({ pathname: "/settings/mailbox", params: { account: look.id } })
            }
          />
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

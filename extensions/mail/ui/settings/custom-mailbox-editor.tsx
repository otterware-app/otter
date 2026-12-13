import { getAccountColor, getAccountDisplayName } from "@otter/client/account-style";
import { aliasMailboxesOf } from "../../client/alias-mailboxes";
import { customMailboxLook, type CustomMailbox } from "../../client/custom-mailboxes";
import type { MailAccount } from "../../client/types";
import { Button } from "@otter/ui/components/button";
import { DraftInput } from "@otter/ui/components/input";
import { SettingsResetButton, SettingsRow, SettingsSection } from "@otter/ui/components/settings";
import { Switch } from "@otter/ui/components/switch";
import { deleteCustomMailbox, saveCustomMailbox } from "@otter/otter-web/extension-kit/mailboxes";
import {
  AccountAvatar,
  MailboxColorPicker,
} from "@otter/otter-web/extension-kit/settings/account-appearance";
import { searchableSetting } from "@otter/otter-web/extension-kit/settings/settings-catalog";

export function CustomMailboxEditor({
  mailbox,
  accounts,
  onDeleted,
}: {
  mailbox: CustomMailbox;
  accounts: MailAccount[];
  onDeleted: () => void;
}) {
  const save = (patch: Partial<CustomMailbox>) => saveCustomMailbox({ ...mailbox, ...patch });
  const chosen = mailbox.mailboxes === "all" ? accounts.map((a) => a.id) : mailbox.mailboxes;
  const look = customMailboxLook(mailbox);
  const color = getAccountColor(look);
  return (
    <>
      <SettingsSection
        {...searchableSetting("custom-mailbox")}
        title={mailbox.name}
        icon={<AccountAvatar account={look} />}
      >
        <SettingsRow
          title="Name"
          description="Shown in the sidebar and the mailbox switcher."
          control={
            <DraftInput
              value={mailbox.name}
              onCommit={(name) => {
                if (name) save({ name });
              }}
              aria-label="Name of the custom mailbox"
              className="@min-[32rem]/settings-row:w-56"
            />
          }
        />
        <SettingsRow
          title="Color"
          resetAction={
            mailbox.color ? (
              <SettingsResetButton label="color" onClick={() => save({ color: undefined })} />
            ) : null
          }
          description="Its picture's, and the app's while it's open."
          control={
            <MailboxColorPicker
              color={color}
              label={`Color for ${mailbox.name}`}
              onPick={(swatch) => save({ color: swatch })}
            />
          }
        />
      </SettingsSection>

      <SettingsSection
        title="Fed from"
        description="Its Inbox is all of theirs, and so on for Starred, Sent, Drafts, Archive, Junk and Trash."
      >
        <SettingsRow
          title="Every mailbox"
          description="Every account's, those you add later too."
          control={
            <Switch
              checked={mailbox.mailboxes === "all"}
              aria-label="Every mailbox"
              onCheckedChange={(all) => save({ mailboxes: all ? "all" : chosen })}
            />
          }
        />
        {mailbox.mailboxes === "all"
          ? null
          : accounts
              .flatMap((account) => [
                { id: account.id, name: getAccountDisplayName(account), detail: account.email },
                ...aliasMailboxesOf(account, accounts).map((alias) => ({
                  id: alias.id,
                  name: alias.name,
                  detail: `${alias.alias.address} · in ${getAccountDisplayName(account)}`,
                })),
              ])
              .map(({ id, name, detail }) => (
                <SettingsRow
                  key={id}
                  title={name}
                  description={detail}
                  control={
                    <Switch
                      checked={chosen.includes(id)}
                      aria-label={`${name} in ${mailbox.name}`}
                      onCheckedChange={(on) =>
                        save({
                          mailboxes: on ? [...chosen, id] : chosen.filter((c) => c !== id),
                        })
                      }
                    />
                  }
                />
              ))}
      </SettingsSection>

      <SettingsSection title="Delete">
        <SettingsRow
          title="Delete mailbox"
          description="Removes it from the sidebar. Its mail stays in the mailboxes it comes from."
          control={
            <Button
              size="sm"
              variant="destructive"
              onClick={() => {
                deleteCustomMailbox(mailbox.id);
                onDeleted();
              }}
            >
              Delete
            </Button>
          }
        />
      </SettingsSection>
    </>
  );
}

import { useEffect, useRef, useState } from "react";
import { track } from "@otter/client/usage";
import { useQuery } from "@tanstack/react-query";
import { Switch } from "@otter/ui/components/switch";
import { useAliasMailInParent } from "../mailboxes";
import type { AliasMailbox } from "@otter/contracts";
import {
  aliasMailboxId,
  aliasMailboxLook,
  aliasMailboxesOf,
  withAliasMailbox,
  type AliasMailboxEntry,
} from "@otter/extension-mail/client/alias-mailboxes";
import { mailApi } from "@otter/extension-mail/client/api";
import { toast } from "@otter/ui/components/toast";
import { useAccounts, useAddAccount, useUpdateAccount } from "@otter/extension-mail/client/hooks";
import { RichTextArea, type RichTextRef } from "../editor/rich-text";
import {
  capabilitiesOf,
  mailServerName,
  signInAgain,
} from "@otter/extension-mail/client/capabilities";
import { getAccountColor, getAccountDisplayName } from "@otter/client/account-style";
import type { MailAccount } from "@otter/extension-mail/client/types";
import { searchableSetting } from "./settings-catalog";
import { MailboxPictureRow } from "./mailbox-picture";
import { AccountAvatar, MailboxColorPicker } from "./account-appearance";
import { Button } from "@otter/ui/components/button";
import { SettingsResetButton, SettingsRow, SettingsSection } from "@otter/ui/components/settings";
import { DraftInput, Input } from "@otter/ui/components/input";

export function editedSignature(editor: RichTextRef): string {
  const html = editor.getHTML();
  return editor.getText().trim() || /<img\b/i.test(html) ? html : "";
}

/** How the account's mailbox shows and what it sends: on its page in Accounts. */
export function MailboxEditor({ account }: { account: MailAccount }) {
  const updateAccount = useUpdateAccount();
  const signIn = useAddAccount();
  const displayName = getAccountDisplayName(account);
  const capabilities = capabilitiesOf(account);
  const signatureRef = useRef<RichTextRef>(null);
  const [shown, setShown] = useState(account.signature ?? "");
  const loadedRef = useRef<string | null>(null);
  useEffect(() => {
    loadedRef.current = signatureRef.current ? editedSignature(signatureRef.current) : null;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Re-run this DOM/reset lifecycle when its explicit trigger changes, even when the callback reads refs.
  }, [shown]);
  useEffect(() => {
    const next = account.signature ?? "";
    const editor = signatureRef.current;
    if (next === shown) return;
    if (!editor || editedSignature(editor) === loadedRef.current) setShown(next);
  }, [account.signature, shown]);

  const saveSignature = () => {
    const editor = signatureRef.current;
    if (!editor) return;
    const html = editedSignature(editor);
    if (html === loadedRef.current) return;
    console.log("[Settings:updateSignature]", { accountId: account.id });
    void updateAccount.mutateAsync({ accountId: account.id, signature: html }).then(
      (saved) => {
        setShown(saved.signature ?? "");
        if (saved.signatureInGmail === false) {
          toast.info("Signature saved in Otter, not in Gmail", {
            description: `Sign in to ${account.email} again to let Otter save it in Gmail too.`,
            action: {
              label: "Sign in",
              onClick: () => void signIn.mutateAsync(signInAgain(account)).catch(() => {}),
            },
          });
          return;
        }
        toast.success(
          capabilities.serverSignatures ? "Signature saved in Gmail" : "Signature saved",
        );
      },
      (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        toast.error("Couldn't save the signature", { description: message });
      },
    );
  };

  return (
    <>
      <SettingsSection title="Mailbox">
        <SettingsRow
          {...searchableSetting("mailbox-display-name")}
          resetAction={
            account.displayName ? (
              <SettingsResetButton
                label="mailbox display name"
                onClick={() =>
                  void updateAccount.mutateAsync({ accountId: account.id, displayName: "" })
                }
              />
            ) : null
          }
          description="Shown in the sidebar and account switcher. Only used in Otter."
          control={
            <DraftInput
              value={displayName}
              onCommit={(name) => {
                if (!name) return;
                console.log("[Settings:renameAccount]", { accountId: account.id, name });
                void updateAccount.mutateAsync({ accountId: account.id, displayName: name });
              }}
              aria-label={`Display name for ${account.email}`}
              className="@min-[32rem]/settings-row:w-56"
            />
          }
        />
        <SettingsRow
          id={searchableSetting("mailbox-color").id}
          resetAction={
            getAccountColor(account) !== getAccountColor({ id: account.id }) ? (
              <SettingsResetButton
                label="mailbox color"
                onClick={() =>
                  void updateAccount.mutateAsync({
                    accountId: account.id,
                    color: "",
                  })
                }
              />
            ) : null
          }
          title="Color"
          description="Marks this mailbox's mail in custom mailboxes."
          control={
            <MailboxColorPicker
              color={getAccountColor(account)}
              label={`Color for ${account.email}`}
              onPick={(swatch) =>
                void updateAccount.mutateAsync({ accountId: account.id, color: swatch })
              }
            />
          }
        />
        <MailboxPictureRow account={account} />
      </SettingsSection>

      <SettingsSection
        {...searchableSetting("signature")}
        description={
          capabilities.serverSignatures
            ? "Added to new messages, replies and forwards from this account. Saved in Gmail, so it's the same there and on every device."
            : "Added to new messages, replies and forwards from this account, on every device with your Otter account."
        }
        headerAction={
          <Button size="sm" variant="primary" onClick={saveSignature}>
            Save signature
          </Button>
        }
      >
        <RichTextArea
          key={shown}
          ref={signatureRef}
          placeholder="Your signature…"
          ariaLabel={`Signature for ${account.email}`}
          minHeightClass="min-h-[96px]"
          initialHTML={shown}
        />
      </SettingsSection>

      {capabilities.sendAs === "device" || account.sendAs?.length ? (
        <SendAsSection account={account} />
      ) : null}
    </>
  );
}

function SendAsSection({ account }: { account: MailAccount }) {
  const updateAccount = useUpdateAccount();
  const [adding, setAdding] = useState("");
  const editable = capabilitiesOf(account).sendAs === "device";
  const addresses = account.sendAs ?? [];
  const mailboxes = useAccounts().data ?? [];
  const aliasMailboxes = aliasMailboxesOf(account, mailboxes);
  const ownMailboxes = new Set(aliasMailboxes.map((a) => a.id));
  const [aliasMailInParent, setAliasMailInParent] = useAliasMailInParent(account);
  const name = getAccountDisplayName(account);
  const suggested = useQuery({
    queryKey: ["send-as-suggestions", account.id, addresses.join()],
    queryFn: () => mailApi.suggestSendAs(account.id),
    enabled: editable,
  }).data;

  const save = (sendAs: string[]) => {
    console.log("[Settings:updateSendAs]", { accountId: account.id, count: sendAs.length });
    return updateAccount.mutateAsync({ accountId: account.id, sendAs }).catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      toast.error("Couldn't save the addresses", { description: message });
      throw err;
    });
  };
  const add = (address = adding.trim()) => {
    if (!address) return;
    void save([...addresses, address]).then(
      () => setAdding(""),
      () => {},
    );
  };
  const ownMailboxSwitch = (address: string, id?: string) =>
    !editable ||
    mailboxes.some((a) => aliasMailboxId(a.email) === aliasMailboxId(address)) ? null : (
      <label id={id} className="flex items-center gap-2 text-xs text-muted-foreground">
        Own mailbox
        <Switch
          checked={ownMailboxes.has(aliasMailboxId(address))}
          aria-label={`${address} has its own mailbox`}
          onCheckedChange={(on) => {
            console.log("[Settings:ownMailbox]", { accountId: account.id, on });
            if (on) track("alias_mailbox_created");
            void updateAccount
              .mutateAsync({
                accountId: account.id,
                ...(addresses.includes(address) ? {} : { sendAs: [...addresses, address] }),
                aliasMailboxes: withAliasMailbox(account, address, on ? {} : null),
              })
              .catch((err: unknown) => {
                const message = err instanceof Error ? err.message : String(err);
                toast.error("Couldn't change its mailbox", { description: message });
              });
          }}
        />
      </label>
    );

  return (
    <SettingsSection
      {...searchableSetting("send-as")}
      description={
        editable
          ? `Other addresses ${mailServerName(account)} lets you send from, like an alias or your own domain's. Offered in From, and replies go from the address the mail was sent to.`
          : "From Gmail's “Send mail as” settings. Offered in From, and replies go from the address the mail was sent to."
      }
    >
      <SettingsRow title={account.email} description="This mailbox's own address" />
      {addresses.map((address, i) => (
        <SettingsRow
          key={address}
          title={address}
          control={
            editable ? (
              <div className="flex items-center gap-4">
                {ownMailboxSwitch(
                  address,
                  i === 0 ? searchableSetting("own-mailbox").id : undefined,
                )}
                <Button
                  size="sm"
                  onClick={() => void save(addresses.filter((a) => a !== address)).catch(() => {})}
                >
                  Remove
                </Button>
              </div>
            ) : null
          }
        />
      ))}
      {aliasMailboxes.length > 0 ? (
        <SettingsRow
          {...searchableSetting("alias-mail-in-parent")}
          title={`Their mail in ${name} too`}
          description={`Mail for ${new Intl.ListFormat("en-GB").format(aliasMailboxes.map((a) => a.name))} also shows in ${name}'s tab. Off, ${name} shows only the rest.`}
          control={
            <Switch
              checked={aliasMailInParent}
              onCheckedChange={setAliasMailInParent}
              aria-label={`Mail of ${name}'s own mailboxes in ${name} too`}
            />
          }
        />
      ) : null}
      {editable
        ? suggested?.map((address) => (
            <SettingsRow
              key={address}
              title={address}
              description="Found in your mail"
              control={
                <div className="flex items-center gap-4">
                  {ownMailboxSwitch(address)}
                  <Button size="sm" disabled={updateAccount.isPending} onClick={() => add(address)}>
                    Add
                  </Button>
                </div>
              }
            />
          ))
        : null}
      {editable ? (
        <SettingsRow
          title="Add an address"
          control={
            <div className="flex items-center gap-2">
              <Input
                type="email"
                value={adding}
                placeholder="you@yourdomain.com"
                aria-label={`Another address ${account.email} sends from`}
                onChange={(e) => setAdding(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") add();
                }}
                className="@min-[32rem]/settings-row:w-56"
              />
              <Button
                size="sm"
                disabled={!adding.trim() || updateAccount.isPending}
                onClick={() => add()}
              >
                Add
              </Button>
            </div>
          }
        />
      ) : null}
    </SettingsSection>
  );
}

export function AliasMailboxEditor({
  entry,
  onStop,
}: {
  entry: AliasMailboxEntry;
  onStop: () => void;
}) {
  const updateAccount = useUpdateAccount();
  const { parent, alias } = entry;
  const parentName = getAccountDisplayName(parent);
  const signatureRef = useRef<RichTextRef>(null);
  const save = (patch: Partial<AliasMailbox> | null, done?: string) =>
    updateAccount
      .mutateAsync({
        accountId: parent.id,
        aliasMailboxes: withAliasMailbox(parent, alias.address, patch),
      })
      .then(
        () => {
          if (done) toast.success(done);
        },
        (err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          toast.error("Couldn't save the change", { description: message });
        },
      );
  const saveSignature = () => {
    const editor = signatureRef.current;
    if (!editor) return;
    console.log("[Settings:aliasSignature]", { accountId: parent.id });
    void save({ signature: editedSignature(editor) }, "Signature saved");
  };
  const defaultColor = getAccountColor({ id: entry.id });
  return (
    <>
      <SettingsSection
        {...searchableSetting("alias-mailbox")}
        title={entry.name}
        icon={<AccountAvatar account={aliasMailboxLook(entry)} />}
        headerAction={<span className="text-xs text-muted-foreground">{alias.address}</span>}
      >
        <SettingsRow
          title="Display name"
          resetAction={
            alias.name ? (
              <SettingsResetButton label="display name" onClick={() => void save({ name: "" })} />
            ) : null
          }
          description="Shown in the sidebar and in notifications of its mail."
          control={
            <DraftInput
              value={entry.name}
              onCommit={(name) => {
                if (!name) return;
                console.log("[Settings:renameAliasMailbox]", { accountId: parent.id });
                void save({ name });
              }}
              aria-label={`Display name for ${alias.address}`}
              className="@min-[32rem]/settings-row:w-56"
            />
          }
        />
        <SettingsRow
          title="Color"
          resetAction={
            entry.color !== defaultColor ? (
              <SettingsResetButton label="color" onClick={() => void save({ color: "" })} />
            ) : null
          }
          description="Its tab's, and the app's while it's open."
          control={
            <MailboxColorPicker
              color={entry.color}
              label={`Color for ${alias.address}`}
              onPick={(color) => void save({ color })}
            />
          }
        />
        <MailboxPictureRow account={aliasMailboxLook(entry)} alias={entry} />
        <SettingsRow
          title="Own mailbox"
          description={`Its mail stays in ${parentName}. Off, it's one of the addresses ${parentName} sends from.`}
          control={
            <Switch
              checked
              aria-label={`${alias.address} has its own mailbox`}
              onCheckedChange={() => {
                console.log("[Settings:ownMailbox]", { accountId: parent.id, on: false });
                void save(null).then(onStop);
              }}
            />
          }
        />
      </SettingsSection>
      <SettingsSection
        title="Signature"
        description={`Added to new messages, replies and forwards from ${alias.address}. Without one, ${parentName}'s is.`}
        headerAction={
          <Button size="sm" variant="primary" onClick={saveSignature}>
            Save signature
          </Button>
        }
      >
        <RichTextArea
          ref={signatureRef}
          placeholder={`${parentName}'s signature…`}
          ariaLabel={`Signature for ${alias.address}`}
          minHeightClass="min-h-[96px]"
          initialHTML={alias.signature ?? ""}
        />
      </SettingsSection>
    </>
  );
}

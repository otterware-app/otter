import { grantsService } from "../../client/capabilities";
import { newCustomMailboxId } from "../../client/custom-mailboxes";
import { useAccounts } from "../../client/hooks";
import { useLatest } from "@otter/client/use-latest";
import { track } from "@otter/client/usage";
import { Button } from "@otter/ui/components/button";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "@otter/ui/components/settings";
import { Switch } from "@otter/ui/components/switch";
import { useNavigate } from "@tanstack/react-router";
import type { ModuleSettingsProps } from "@otter/otter-web/extension-kit";
import { ArrowLeftIcon, PlusIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import {
  setFeatureEnabled,
  useDisabledMailFeatures,
  useEnabledExtensions,
} from "@otter/otter-web/extension-kit/extensions/registry";
import {
  arrangeMailboxes,
  saveCustomMailbox,
  useCustomMailboxes,
  useMailboxArrangement,
  type MailboxTab,
} from "@otter/otter-web/extension-kit/mailboxes";
import { CustomMailboxEditor } from "./custom-mailbox-editor";
import { MailBehavior } from "./mail-behavior";
import { MailboxList } from "./mailbox-list";
import { searchableSetting } from "@otter/otter-web/extension-kit/settings/settings-catalog";

export function MailPane({ item, onSelect }: ModuleSettingsProps) {
  const navigate = useNavigate();
  const accountsQuery = useAccounts();
  const accounts = accountsQuery.data ?? [];
  const arrangement = useMailboxArrangement();
  const customs = useCustomMailboxes();
  const tabs = arrangeMailboxes(accounts, arrangement, customs);
  const open = (tab: MailboxTab) => {
    if (tab.custom) onSelect(tab.id);
    else void navigate({ to: "/settings/$pane/$item", params: { pane: "accounts", item: tab.id } });
  };
  const createCustom = () => {
    const id = newCustomMailboxId();
    const name = customs.some((c) => c.name === "Combined") ? "New mailbox" : "Combined";
    saveCustomMailbox({ id, name, mailboxes: "all" });
    track("custom_mailbox_created");
    return id;
  };
  // Asked for from elsewhere (the command palette): made once, then shown.
  const created = useRef(false);
  const createForEffect = useLatest(createCustom);
  const navigateForEffect = useLatest(navigate);
  useEffect(() => {
    if (item !== "new" || created.current) return;
    created.current = true;
    const id = createForEffect.current();
    void navigateForEffect.current({
      to: "/settings/$pane/$item",
      params: { pane: "mail", item: id },
      replace: true,
    });
  }, [item, createForEffect, navigateForEffect]);
  // An account's mailbox, or an address's, is set up on its page in Accounts.
  const elsewhere = tabs.find((tab) => !tab.custom && tab.id === item)?.id;
  useEffect(() => {
    if (!elsewhere) return;
    void navigateForEffect.current({
      to: "/settings/$pane/$item",
      params: { pane: "accounts", item: elsewhere },
      replace: true,
    });
  }, [elsewhere, navigateForEffect]);

  const custom = customs.find((c) => c.id === item);
  if (custom) {
    return (
      <SettingsPageContainer className="space-y-8">
        <div className="px-[17px]">
          <Button size="sm" variant="ghost-muted" className="-ml-2.5" onClick={() => onSelect()}>
            <ArrowLeftIcon />
            Mail
          </Button>
        </div>
        <CustomMailboxEditor
          key={custom.id}
          mailbox={custom}
          accounts={accounts.filter((a) => grantsService(a, "mail"))}
          onDeleted={() => onSelect()}
        />
      </SettingsPageContainer>
    );
  }
  return (
    <SettingsPageContainer
      title="Mail"
      description="Your mailboxes in the sidebar, and how mail is checked and read. Each account's name, signature and addresses are on its page in Accounts."
      action={
        <Button size="sm" variant="outline" onClick={() => onSelect(createCustom())}>
          <PlusIcon className="size-3.5" />
          Custom mailbox
        </Button>
      }
    >
      {tabs.length > 0 ? (
        <MailboxList
          tabs={tabs}
          arrangement={arrangement}
          customs={customs}
          accounts={accounts}
          onOpen={open}
        />
      ) : (
        <SettingsSection {...searchableSetting("mailboxes")}>
          <SettingsRow
            title={accountsQuery.isLoading ? "Loading mailboxes…" : "No mailboxes yet"}
            description="Add a Google, Microsoft or iCloud account, or any mailbox that works with IMAP, in Accounts."
            control={
              <Button
                size="sm"
                onClick={() =>
                  void navigate({ to: "/settings/$pane", params: { pane: "accounts" } })
                }
              >
                Accounts
              </Button>
            }
          />
        </SettingsSection>
      )}
      <MailBehavior />
      <MailFeatures />
    </SettingsPageContainer>
  );
}

function MailFeatures() {
  const disabled = useDisabledMailFeatures();
  const mailFeatures = useEnabledExtensions().flatMap((extension) => extension.mailFeatures ?? []);
  if (mailFeatures.length === 0) return null;

  return (
    <>
      <SettingsSection title="Features">
        {mailFeatures.map(({ id, name, description }) => {
          const enabled = !disabled.has(id);
          return (
            <SettingsRow
              key={id}
              id={id}
              title={name}
              description={description}
              control={
                <Switch
                  checked={enabled}
                  onCheckedChange={(on) => setFeatureEnabled(id, on)}
                  aria-label={`${enabled ? "Turn off" : "Turn on"} ${name}`}
                />
              }
            />
          );
        })}
      </SettingsSection>
      {mailFeatures.map(({ id, Settings }) =>
        Settings && !disabled.has(id) ? <Settings key={id} /> : null,
      )}
    </>
  );
}

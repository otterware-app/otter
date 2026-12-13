import { grantsService } from "@otter/client/mail/capabilities";
import { newCustomMailboxId } from "@otter/client/mail/custom-mailboxes";
import { useAccounts } from "@otter/client/mail/hooks";
import { useLatest } from "@otter/client/use-latest";
import { track } from "@otter/client/usage";
import { Button } from "@otter/ui/components/button";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "@otter/ui/components/settings";
import { Switch } from "@otter/ui/components/switch";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, PlusIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import {
  availableExtensions,
  setExtensionEnabled,
  useDisabledExtensions,
} from "../extensions/registry";
import {
  arrangeMailboxes,
  saveCustomMailbox,
  useCustomMailboxes,
  useMailboxArrangement,
  type MailboxTab,
} from "../mailboxes";
import { CustomMailboxEditor } from "./custom-mailbox-editor";
import { MailBehavior } from "./mail-behavior";
import { MailboxList } from "./mailbox-list";
import { searchableSetting, type SettingsSearchItemId } from "./settings-catalog";

export function MailPane({ item }: { item?: string }) {
  const navigate = useNavigate();
  const accountsQuery = useAccounts();
  const accounts = accountsQuery.data ?? [];
  const arrangement = useMailboxArrangement();
  const customs = useCustomMailboxes();
  const tabs = arrangeMailboxes(accounts, arrangement, customs);
  const open = (tab: MailboxTab) =>
    void navigate({
      to: "/settings/$pane/$item",
      params: { pane: tab.custom ? "mail" : "accounts", item: tab.id },
    });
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
          <Button
            size="sm"
            variant="ghost-muted"
            className="-ml-2.5"
            onClick={() => void navigate({ to: "/settings/$pane", params: { pane: "mail" } })}
          >
            <ArrowLeftIcon />
            Mail
          </Button>
        </div>
        <CustomMailboxEditor
          key={custom.id}
          mailbox={custom}
          accounts={accounts.filter((a) => grantsService(a, "mail"))}
          onDeleted={() => void navigate({ to: "/settings/$pane", params: { pane: "mail" } })}
        />
      </SettingsPageContainer>
    );
  }
  return (
    <SettingsPageContainer
      title="Mail"
      description="Your mailboxes in the sidebar, and how mail is checked and read. Each account's name, signature and addresses are on its page in Accounts."
      action={
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            void navigate({
              to: "/settings/$pane/$item",
              params: { pane: "mail", item: createCustom() },
            })
          }
        >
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

const MAIL_FEATURE_SEARCH_IDS: ReadonlySet<string> = new Set([
  "sign-in-codes",
  "calendar-invites",
  "translation",
]);

function MailFeatures() {
  const disabled = useDisabledExtensions();
  const mailFeatures = availableExtensions().filter((ext) => ext.manifest.category === "mail");
  if (mailFeatures.length === 0) return null;

  return (
    <>
      <SettingsSection title="Features">
        {mailFeatures.map((ext) => {
          const { id, name, description } = ext.manifest;
          const enabled = !disabled.has(id);
          const searchProps = MAIL_FEATURE_SEARCH_IDS.has(id)
            ? searchableSetting(id as SettingsSearchItemId)
            : { id, title: name };
          return (
            <SettingsRow
              key={id}
              {...searchProps}
              title={name}
              description={description}
              control={
                <Switch
                  checked={enabled}
                  onCheckedChange={(on) => {
                    console.log("[Settings:setMailFeature]", { id, on });
                    setExtensionEnabled(id, on);
                  }}
                  aria-label={`${enabled ? "Turn off" : "Turn on"} ${name}`}
                />
              }
            />
          );
        })}
      </SettingsSection>
      {mailFeatures.map((ext) => {
        if (disabled.has(ext.manifest.id) || !ext.Settings) return null;
        const FeatureSettings = ext.Settings;
        return <FeatureSettings key={ext.manifest.id} />;
      })}
    </>
  );
}

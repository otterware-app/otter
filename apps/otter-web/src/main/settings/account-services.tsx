import { signInName } from "@otter/extension-mail/client/capabilities";
import type { MailAccount } from "@otter/contracts/mail-model";
import { isAccountConnection, type ResourceKind } from "@otter/contracts";
import { Button } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { SettingsGroup, SettingsRow, SettingsSection } from "@otter/ui/components/settings";
import { Switch } from "@otter/ui/components/switch";
import { toast } from "@otter/ui/components/toast";
import { PlusIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { AddMailboxMenu } from "@otter/extension-mail/ui/add-mailbox";
import { useConnections, useConnectionSignIn } from "@otter/client/connections";
import { AllowAccessButton } from "./allow-access";
import { CalendarOutlineIcon, MailOutlineIcon } from "../shell/app-icons";
import {
  applyChosenServices,
  requestAccountService,
  setAccountService,
  useOfferedServices,
} from "./account-service-access";
import { searchableSetting } from "./settings-catalog";

export const SERVICE_DETAILS = {
  mail: {
    Icon: MailOutlineIcon,
    label: "Mail",
    description: "Its mail in the sidebar, synced on every device.",
  },
  calendar: {
    Icon: CalendarOutlineIcon,
    label: "Calendar",
    description: "Its calendars in Calendar, with their reminders.",
  },
};

type SignInProvider = "google" | "microsoft";

const PROVIDER_NAMES: Record<SignInProvider, string> = { google: "Google", microsoft: "Microsoft" };

export function CancelSignIn({ cancel }: { cancel: () => Promise<void> }) {
  return (
    <Button
      size="sm"
      onClick={() =>
        void cancel().catch((error: unknown) =>
          toast.error("Couldn't cancel sign-in", {
            description: error instanceof Error ? error.message : String(error),
          }),
        )
      }
    >
      Cancel sign-in
    </Button>
  );
}

/**
 * Adds an account from a menu of kinds. Google and Microsoft first ask what it's for, as macOS's
 * Internet Accounts does, so their sign-in asks only for those services.
 */
export function AddAccountButton({
  services,
  onAdded,
}: {
  services: ReactNode;
  onAdded: (account: Pick<MailAccount, "id">) => void;
}) {
  const mutation = useConnectionSignIn();
  const offered = useOfferedServices();
  const [choosing, setChoosing] = useState<SignInProvider | null>(null);
  if (mutation.isPending) return <CancelSignIn cancel={mutation.cancel} />;
  const signIn = (provider: SignInProvider, chosen: ResourceKind[]) => {
    setChoosing(null);
    void mutation.mutateAsync({ provider, services: chosen }).then(
      (connection) => {
        if (!connection) return;
        applyChosenServices({ id: connection.id, email: connection.label }, chosen, offered);
        onAdded(connection);
      },
      (err: unknown) =>
        toast.error("Couldn't add the account", {
          description: err instanceof Error ? err.message : String(err),
        }),
    );
  };
  return (
    <>
      <AddMailboxMenu
        onGmail={() => setChoosing("google")}
        onOutlook={() => setChoosing("microsoft")}
        onAdded={onAdded}
        align="end"
        services={services}
      >
        <Button size="sm" variant="outline">
          <PlusIcon className="size-3.5" />
          Add account
        </Button>
      </AddMailboxMenu>
      {choosing ? (
        <ChooseServices
          offered={offered}
          provider={choosing}
          onCancel={() => setChoosing(null)}
          onContinue={(chosen) => signIn(choosing, chosen)}
        />
      ) : null}
    </>
  );
}

/** Before signing in to Google or Microsoft: what the account is for. */
function ChooseServices({
  offered,
  provider,
  onCancel,
  onContinue,
}: {
  offered: ResourceKind[];
  provider: SignInProvider;
  onCancel: () => void;
  onContinue: (services: ResourceKind[]) => void;
}) {
  const [chosen, setChosen] = useState<Record<ResourceKind, boolean>>({
    mail: true,
    calendar: true,
  });
  const services = offered.filter((kind) => chosen[kind]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title={`Add a ${PROVIDER_NAMES[provider]} account`}
      description={`Choose what Otter uses it for. ${PROVIDER_NAMES[provider]} asks you to allow only that, and you can change it later on its page in Accounts.`}
      confirmLabel="Continue"
      confirmDisabled={services.length === 0}
      onConfirm={() => onContinue(services)}
    >
      <SettingsGroup>
        {offered.map((kind) => {
          const { Icon, label, description } = SERVICE_DETAILS[kind];
          return (
            <label
              key={kind}
              data-slot="settings-row"
              className="flex cursor-pointer items-center gap-3 px-4 py-2.5"
            >
              <Icon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm text-foreground">{label}</span>
                <span className="block text-body leading-[18px] text-muted-foreground">
                  {description}
                </span>
              </span>
              <Switch
                checked={chosen[kind]}
                onCheckedChange={(on) => setChosen((c) => ({ ...c, [kind]: on }))}
                aria-label={label}
              />
            </label>
          );
        })}
      </SettingsGroup>
    </Dialog>
  );
}

export function AccountServices({
  account,
  enabled,
}: {
  account: MailAccount;
  enabled: Record<ResourceKind, boolean>;
}) {
  const connection = useConnections()
    .data?.filter(isAccountConnection)
    .find((c) => c.id === account.id);
  const offered = useOfferedServices();
  const signIn = useConnectionSignIn();
  const visible = connection?.resources.filter(({ kind }) => offered.includes(kind));
  if (!connection || !visible?.length) return null;
  const allow = (kind: ResourceKind) => {
    void requestAccountService(account, kind, connection.resources, signIn.mutateAsync).catch(
      (err: unknown) =>
        toast.error(`Couldn't sign in to ${account.email}`, {
          description: err instanceof Error ? err.message : String(err),
        }),
    );
  };
  // IMAP gives no access to allow, and a signed-out sign-in is asked to sign in above.
  const asks = connection.provider !== "imap" && connection.signedIn;
  return (
    <SettingsSection
      {...searchableSetting("account-services")}
      description={`What Otter uses from ${account.email}, on every device.`}
    >
      {visible.map((resource) => {
        const { label, description } = SERVICE_DETAILS[resource.kind];
        const on = enabled[resource.kind];
        const needs = asks && on ? resource.needs : [];
        const [first] = needs;
        return (
          <SettingsRow
            key={resource.kind}
            title={label}
            description={
              !resource.granted
                ? `Not allowed: turning it on asks ${signInName(account)} to allow it.`
                : !on
                  ? "Turned off: not synced or shown."
                  : first
                    ? needs.map((need) => need.consequence).join(". ")
                    : description
            }
            control={
              <div className="flex items-center gap-3">
                {first ? (
                  <AllowAccessButton account={account} label={first.allow} className="h-7" />
                ) : null}
                <Switch
                  checked={on}
                  disabled={signIn.isPending}
                  onCheckedChange={(next) =>
                    next && !resource.granted
                      ? allow(resource.kind)
                      : setAccountService(account, resource.kind, next)
                  }
                  aria-label={`Use ${account.email}'s ${label.toLowerCase()}`}
                />
              </div>
            }
          />
        );
      })}
    </SettingsSection>
  );
}

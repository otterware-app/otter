import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, LaptopIcon } from "lucide-react";
import { useState } from "react";

import { useAccounts } from "@otter/extension-mail/client/hooks";
import { otterApi } from "@otter/client/otter-account";
import type { OtterAccountState, OtterDevice } from "@otter/contracts";
import { Avatar, AvatarFallback, AvatarImage } from "@otter/ui/components/avatar";
import { Button } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import {
  SettingsGroup,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "@otter/ui/components/settings";
import { Switch } from "@otter/ui/components/switch";
import { Text } from "@otter/ui/components/text";
import { toast } from "@otter/ui/components/toast";
import { cn } from "@otter/ui/lib/utils";

import {
  availableExtensions,
  setExtensionEnabled,
  useDisabledExtensions,
} from "../extensions/registry";
import { showSignIn, SignInControl, useOtterSignIn } from "./otter-sign-in";
import { searchableSetting } from "./settings-catalog";
import { timeAgo } from "./time-ago";

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function OtterAvatar({
  user,
  className,
}: {
  user: NonNullable<OtterAccountState["user"]>;
  className?: string;
}) {
  return (
    <Avatar size="md" className={className}>
      {user.picture ? <AvatarImage src={user.picture} alt={user.email} /> : null}
      <AvatarFallback>{(user.name ?? user.email)[0]?.toUpperCase()}</AvatarFallback>
    </Avatar>
  );
}

const DRIVE = "otter-drive";

/** What the Otter account gives: Sync always, Drive while its plugin is on (null where it isn't offered). */
export function useOtterServices(): { drive: boolean | null } {
  const disabled = useDisabledExtensions();
  const offered = availableExtensions().some((e) => e.manifest.id === DRIVE);
  return { drive: offered ? !disabled.has(DRIVE) : null };
}

function OtterServices({ realtime }: { realtime: OtterAccountState["realtime"] }) {
  const navigate = useNavigate();
  const { drive } = useOtterServices();
  const status = REALTIME_STATUS[realtime];
  return (
    <SettingsSection
      {...searchableSetting("otter-services")}
      description="What your Otter account gives Otter, on every device you sign in on."
    >
      <SettingsRow
        title="Sync"
        description="Your mailboxes, agents, chats and preferences on every device."
        status={
          <span className="flex items-center gap-1.5">
            <span aria-hidden className={cn("size-1.5 rounded-full", status.dot)} />
            {status.text}
          </span>
        }
      />
      {drive === null ? null : (
        <SettingsRow
          title="Drive"
          description={
            drive
              ? "Your Otter Drive documents in Drive, and attachments saved from mail."
              : "Turned off: Drive isn't shown and nothing is saved to it."
          }
          control={
            <div className="flex items-center gap-3">
              {drive ? (
                <Button
                  size="sm"
                  onClick={() =>
                    void navigate({ to: "/settings/$pane", params: { pane: "drive" } })
                  }
                >
                  Settings
                </Button>
              ) : null}
              <Switch
                checked={drive}
                onCheckedChange={(on) => setExtensionEnabled(DRIVE, on)}
                aria-label="Use Otter Drive"
              />
            </div>
          }
        />
      )}
    </SettingsSection>
  );
}

const REALTIME_STATUS = {
  live: { text: "Connected: new mail arrives as it lands", dot: "bg-primary" },
  connecting: { text: "Connecting…", dot: "bg-muted-foreground/60" },
  off: { text: "Not connected", dot: "bg-muted-foreground/60" },
} as const;

function DevicesSection({ owner }: { owner: string }) {
  const queryKey = ["otter:devices", owner];
  const qc = useQueryClient();
  const devices = useQuery({ queryKey, queryFn: otterApi.listDevices, gcTime: 0 });
  const signOutDevice = useMutation({
    mutationFn: (device: OtterDevice) => otterApi.signOutDevice(device.token),
    onSuccess: () => void qc.invalidateQueries({ queryKey }),
    onError: (err) => toast.error("Couldn't sign that device out", { description: errorText(err) }),
  });

  return (
    <SettingsSection {...searchableSetting("devices")}>
      {devices.isError ? (
        <SettingsRow title="Couldn't load your devices" description={errorText(devices.error)} />
      ) : !devices.data ? (
        <SettingsRow title="Loading devices…" />
      ) : (
        devices.data.map((device) => (
          <SettingsRow
            key={device.token}
            title={
              <span className="flex items-center gap-2">
                <LaptopIcon className="size-4 text-muted-foreground" />
                {device.name}
              </span>
            }
            description={
              device.current ? "This device" : `Last active ${timeAgo(device.lastActiveAt)}`
            }
            control={
              device.current ? null : (
                <Button
                  size="sm"
                  disabled={signOutDevice.isPending}
                  onClick={() => signOutDevice.mutate(device)}
                >
                  Sign out
                </Button>
              )
            }
          />
        ))
      )}
    </SettingsSection>
  );
}

function SignedInPane({ state }: { state: OtterAccountState }) {
  const user = state.user!;
  const mailboxes = useAccounts().data?.length ?? 0;
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const run = (action: () => Promise<unknown>, failure: string) => {
    setBusy(true);
    action()
      .catch((err: unknown) => toast.error(failure, { description: errorText(err) }))
      .finally(() => setBusy(false));
  };

  return (
    <>
      <SettingsGroup>
        <SettingsRow
          id={searchableSetting("otter-account").id}
          title={
            <span className="flex items-center gap-2.5">
              <OtterAvatar user={user} />
              {user.name ?? user.email}
            </span>
          }
          description={`${user.email} · ${
            mailboxes === 1 ? "Your mailbox follows" : `Your ${mailboxes} mailboxes follow`
          } you to every device`}
          control={
            <Button
              size="sm"
              disabled={busy}
              onClick={() => run(otterApi.signOut, "Couldn't sign out")}
            >
              Sign out of Otter
            </Button>
          }
        />
      </SettingsGroup>

      <OtterServices realtime={state.realtime} />
      <DevicesSection owner={state.accountDataId ?? user.id} />

      <SettingsSection title="Delete account">
        <SettingsRow
          {...searchableSetting("delete-otter-account")}
          description="Removes your account and its list of mailboxes from Otter's servers, and signs out every device. Your mail and the mailboxes on each device stay."
          control={
            <Button size="sm" variant="destructive" onClick={() => setConfirmDelete(true)}>
              Delete…
            </Button>
          }
        />
      </SettingsSection>

      <Dialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete your Otter account?"
        confirmLabel={busy ? "Deleting…" : "Delete account"}
        confirmVariant="destructive"
        onConfirm={() =>
          run(
            () => otterApi.deleteAccount().then(() => setConfirmDelete(false)),
            "Couldn't delete the account",
          )
        }
      >
        <Text variant="small">
          Otter's servers forget {user.email} and its list of mailboxes, and every device signs out.
          Nothing is deleted from your mailboxes, and this device keeps its mailboxes and mail.
        </Text>
      </Dialog>
    </>
  );
}

export function OtterAccountPane() {
  const signIn = useOtterSignIn();
  const state = signIn.account;
  const navigate = useNavigate();
  return (
    <SettingsPageContainer className="space-y-8">
      <div className="space-y-5 px-[17px]">
        <Button
          size="sm"
          variant="ghost-muted"
          className="-ml-2.5"
          onClick={() => void navigate({ to: "/settings/$pane", params: { pane: "accounts" } })}
        >
          <ArrowLeftIcon />
          Accounts
        </Button>
        <header>
          <h1
            data-slot="settings-page-title"
            className="text-2xl font-medium leading-7 tracking-[-0.01em] text-foreground"
          >
            Otter account
          </h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Your Otter account brings your mailboxes, agents and chats to every device, with new
            mail pushed as it arrives.
          </p>
        </header>
      </div>
      {!state ? null : !showSignIn(signIn) && state.user ? (
        <SignedInPane key={state.accountDataId ?? state.user.id} state={state} />
      ) : (
        <SettingsGroup>
          <SettingsRow
            id={searchableSetting("otter-account").id}
            title="Sign in to Otter"
            description="Your mailboxes, agents and chats on every device you use, and new mail the moment it arrives. Otter keeps your agents and chats; your mail stays between you and your mail provider."
            control={<SignInControl signIn={signIn} />}
          />
        </SettingsGroup>
      )}
    </SettingsPageContainer>
  );
}

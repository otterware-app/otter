import { providerVersionLabel } from "@otter/client/agents/agent-providers";
import { useRemoveAgent } from "@otter/client/agents/agent-settings";
import type { ProviderSnapshot } from "@otter/client/agents/api";
import { Dialog } from "@otter/ui/components/dialog";
import { DraftInput } from "@otter/ui/components/input";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "@otter/ui/components/settings";
import { Text } from "@otter/ui/components/text";
import { toast } from "@otter/ui/components/toast";
import { Button } from "@otter/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { Switch } from "@otter/ui/components/switch";
import { cn } from "@otter/ui/lib/utils";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, ShieldIcon } from "lucide-react";
import { useRef, useState, type DragEvent, type ReactNode } from "react";
import { PROVIDER_STATUS_DOT, ProviderIcon, providerSummary } from "../agent/agent-providers";
import { EXTENSIONS } from "../extensions/registry";
import type { AgentSettingsProps } from "../extensions/types";
import { PictureError, mailboxPicture } from "./mailbox-picture-image";

export function AgentStatusDot({ status }: { status: ProviderSnapshot["status"] }) {
  return (
    <span
      className={cn("size-1.5 shrink-0 rounded-full", PROVIDER_STATUS_DOT[status])}
      aria-hidden
    />
  );
}

function StatusLine({ provider }: { provider: ProviderSnapshot }) {
  const summary = providerSummary(provider);
  if (provider.enabled && provider.auth.status === "authenticated" && provider.auth.email) {
    return (
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
        <span>Authenticated as</span>
        <span className="text-foreground/80">{provider.auth.email}</span>
        {provider.auth.label ? <span>· {provider.auth.label}</span> : null}
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-1.5">
      <AgentStatusDot status={provider.status} />
      <span>{summary.headline}</span>
      {summary.detail ? (
        <span className="min-w-0 [overflow-wrap:anywhere]">· {summary.detail}</span>
      ) : null}
    </div>
  );
}

export function AgentStatusSection({
  provider,
  isDefault,
  onMakeDefault,
  children,
}: {
  provider: ProviderSnapshot;
  isDefault: boolean;
  onMakeDefault: () => void;
  children?: ReactNode;
}) {
  const version = providerVersionLabel(provider.version);
  return (
    <SettingsSection
      title="Status"
      headerAction={
        version ? <code className="text-xs text-muted-foreground">{version}</code> : null
      }
    >
      <SettingsRow
        title={<StatusLine provider={provider} />}
        control={
          isDefault ? (
            <span className="text-xs text-muted-foreground">Used for new chats</span>
          ) : (
            <Button size="sm" disabled={!provider.enabled} onClick={onMakeDefault}>
              Use for new chats
            </Button>
          )
        }
      />
      {children}
    </SettingsSection>
  );
}

/** The picture you gave the agent, else its kind's mark on a tile. */
export function AgentPicture({
  provider,
  size,
}: {
  provider: ProviderSnapshot;
  size: "sm" | "lg";
}) {
  const box = size === "lg" ? "size-12 rounded-2xl" : "size-9 rounded-xl";
  if (provider.avatar)
    return <img src={provider.avatar} alt="" className={cn(box, "shrink-0 object-cover")} />;
  return (
    <span
      className={cn(
        box,
        "flex shrink-0 items-center justify-center bg-foreground/[0.06] text-foreground",
      )}
    >
      <ProviderIcon kind={provider.kind} className={size === "lg" ? "size-6" : "size-[18px]"} />
    </span>
  );
}

const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");

export function AgentPage({ state, provider, update }: AgentSettingsProps) {
  const navigate = useNavigate();
  const extension = EXTENSIONS.find((e) => e.manifest.id === provider.kind);
  const Settings = extension?.agent?.Settings;
  const input = useRef<HTMLInputElement>(null);
  const [dropping, setDropping] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const back = () => void navigate({ to: "/settings/$pane", params: { pane: "agents" } });
  const { remove, removing } = useRemoveAgent(provider.id, () => {
    setConfirmRemove(false);
    back();
  });

  const usePicture = async (file: File | undefined) => {
    if (!file) return;
    try {
      update({ [provider.id]: { avatar: await mailboxPicture(file) } });
    } catch (err) {
      toast.error("Couldn't use that picture", {
        description:
          err instanceof PictureError
            ? err.message
            : "Couldn't read it. Choose a PNG, JPEG or WebP.",
      });
    }
  };

  return (
    <SettingsPageContainer className="space-y-8">
      <div className="space-y-5 px-[17px]">
        <Button size="sm" variant="ghost-muted" className="-ml-2.5" onClick={back}>
          <ArrowLeftIcon />
          Agents
        </Button>
        <header
          className={cn(
            "-mx-2 flex items-center gap-4 rounded-xl p-2 transition-colors",
            dropping && "bg-accent-surface",
          )}
          onDragOver={(event) => {
            if (!hasFiles(event)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
            setDropping(true);
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null))
              setDropping(false);
          }}
          onDrop={(event) => {
            if (!hasFiles(event)) return;
            event.preventDefault();
            setDropping(false);
            void usePicture(event.dataTransfer.files[0]);
          }}
        >
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`Picture for ${provider.name}`}
              className="cursor-pointer rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <AgentPicture provider={provider} size="lg" />
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem onClick={() => input.current?.click()}>
                {provider.avatar ? "Change picture…" : "Choose picture…"}
              </DropdownMenuItem>
              {provider.avatar ? (
                <DropdownMenuItem onClick={() => update({ [provider.id]: { avatar: "" } })}>
                  Remove picture
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
          <input
            ref={input}
            type="file"
            accept="image/*"
            hidden
            onChange={(event) => {
              void usePicture(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
          <div className="min-w-0 flex-1">
            <DraftInput
              aria-label="Name"
              value={provider.name}
              maxLength={60}
              onCommit={(name) => {
                if (name) update({ [provider.id]: { name } });
              }}
              className="h-9 border-transparent bg-transparent px-1.5 text-2xl font-medium tracking-[-0.01em] hover:border-border/70 focus-visible:bg-canvas"
            />
            <p className="mt-0.5 px-1.5 text-sm text-muted-foreground">
              {extension ? `${extension.manifest.name} · ${extension.manifest.description}` : null}
            </p>
          </div>
          <Switch
            checked={provider.enabled}
            onCheckedChange={(checked: boolean) =>
              update({ [provider.id]: { enabled: Boolean(checked) } })
            }
            aria-label={`${provider.enabled ? "Turn off" : "Turn on"} ${provider.name}`}
          />
        </header>
        {extension?.manifest.dataUse ? (
          <p className="flex items-start gap-2 text-body leading-[18px] text-muted-foreground">
            <ShieldIcon className="mt-px size-3.5 shrink-0" />
            {extension.manifest.dataUse}
          </p>
        ) : null}
      </div>
      <AgentStatusSection
        provider={provider}
        isDefault={provider.id === state.selected}
        onMakeDefault={() => update({ selected: provider.id })}
      />
      {Settings ? <Settings state={state} provider={provider} update={update} /> : null}
      <SettingsSection title="Remove">
        <SettingsRow
          title="Remove agent"
          description="Its settings and keys leave every device. Its chats stay, with nothing to run on."
          control={
            <Button size="sm" variant="destructive" onClick={() => setConfirmRemove(true)}>
              Remove…
            </Button>
          }
        />
      </SettingsSection>
      <Dialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={`Remove ${provider.name}?`}
        confirmLabel={removing ? "Removing…" : "Remove agent"}
        confirmVariant="primary"
        onConfirm={remove}
      >
        <Text variant="small">
          Otter forgets {provider.name} and its key on all your devices. Nothing changes on the
          agent itself. You can add it again any time.
        </Text>
      </Dialog>
    </SettingsPageContainer>
  );
}

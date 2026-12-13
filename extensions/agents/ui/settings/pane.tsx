import { useAgentProviders } from "../../client/agent-providers";
import {
  formatAgo,
  lastChecked as lastCheckedOf,
  needsAttention as providerNeedsAttention,
  useAddAgent,
  useUpdateAgents,
} from "../../client/agent-settings";
import { agentApi, type ProviderSnapshot, type ProvidersState } from "../../client/api";
import { useNow } from "../../client/chat-shelves";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
} from "@otter/ui/components/settings";
import { Button } from "@otter/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { Switch } from "@otter/ui/components/switch";
import { cn } from "@otter/ui/lib/utils";
import type { ModuleSettingsProps } from "@otter/otter-web/extension-kit";
import { ChevronRightIcon, PlusIcon, RotateCwIcon } from "lucide-react";
import { useState } from "react";
import { AgentIcon } from "@otter/otter-web/extension-kit/shell/agent-icon";
import { ProviderIcon, kindName, providerSummary } from "../agent-providers";
import { features } from "@otter/otter-web/extension-kit/features";
import { AutoSettleSection, ChatSection } from "./chat-settings";
import { AgentPage, AgentPicture, AgentStatusDot } from "./agent-page";
import { ConnectedAgentsSection } from "./connected-agents-section";
import {
  showSignIn,
  SignInControl,
  useOtterSignIn,
} from "@otter/otter-web/extension-kit/settings/otter-sign-in";
import { searchableSetting } from "@otter/otter-web/extension-kit/settings/settings-catalog";

/** The kinds this device can add, as a menu: the new agent's page opens to set it up. */
function AddAgentMenu({
  kinds,
  onAdded,
  label = "Add agent",
}: {
  kinds: ProvidersState["kinds"];
  onAdded: (id: string) => void;
  label?: string;
}) {
  const add = useAddAgent(onAdded);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        {...searchableSetting("add-agent")}
        title={undefined}
        render={<Button size="sm" />}
      >
        <PlusIcon />
        {label}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        {kinds.map((k) => (
          <DropdownMenuItem
            key={k.kind}
            icon={<ProviderIcon kind={k.kind} className="size-4" />}
            onClick={() => add(k.kind)}
          >
            {k.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function RefreshAgentsButton({ lastChecked }: { lastChecked: number }) {
  const [refreshing, setRefreshing] = useState(false);
  const now = useNow(1000);

  const refresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    void agentApi.refreshProviders().catch(() => {});
    setTimeout(() => setRefreshing(false), 1500);
  };

  return (
    <Button
      size="sm"
      variant="ghost-muted"
      disabled={refreshing}
      aria-busy={refreshing}
      onClick={refresh}
      title="Refresh agent status"
    >
      <RotateCwIcon className={cn("size-3.5", refreshing && "animate-spin")} />
      <span className="sr-only">Refresh agent status</span>
      <span className="hidden min-w-0 truncate sm:inline">
        {refreshing ? (
          "Refreshing agents"
        ) : lastChecked ? (
          <>
            Checked <span className="font-mono tabular-nums">{formatAgo(now - lastChecked)}</span>
          </>
        ) : (
          "Checking…"
        )}
      </span>
    </Button>
  );
}

export function AgentsPane({ item, onSelect }: ModuleSettingsProps) {
  const signIn = useOtterSignIn();
  const query = useAgentProviders();
  const update = useUpdateAgents();
  const state = query.data;
  if (showSignIn(signIn)) {
    return (
      <SettingsPageContainer title="Agents">
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-10 text-center">
          <AgentIcon className="size-7 text-muted-foreground" />
          <div className="space-y-1">
            <p className="text-sm text-foreground">Your agents are in your Otter account</p>
            <p className="max-w-80 text-body text-pretty text-muted-foreground">
              Sign in to add agents and chat with them, with the same agents and chats on every
              device.
            </p>
          </div>
          <SignInControl signIn={signIn} />
        </div>
      </SettingsPageContainer>
    );
  }

  if (!state) {
    return (
      <SettingsPageContainer title="Agents">
        <p className="text-sm text-muted-foreground">
          {query.isError ? "Agent settings are unavailable." : "Loading agents…"}
        </p>
      </SettingsPageContainer>
    );
  }

  const providers = state.providers;
  const shown = item ? providers.find((p) => p.id === item) : undefined;
  if (shown)
    return (
      <AgentPage
        back={() => onSelect()}
        key={shown.id}
        state={state}
        provider={shown}
        update={update}
      />
    );

  const lastChecked = lastCheckedOf(providers);
  const choices = providers.filter((p) => p.enabled || p.id === state.selected);

  return (
    <SettingsPageContainer
      title="Agents"
      description="The agents behind chat. Add as many as you work with: several Hermes servers, OpenClaw gateways, Claude or Codex setups."
      action={
        <>
          {providers.length > 0 ? <RefreshAgentsButton lastChecked={lastChecked} /> : null}
          {state.kinds.length > 0 ? <AddAgentMenu onAdded={onSelect} kinds={state.kinds} /> : null}
        </>
      }
    >
      {providers.length > 0 ? (
        <SettingsSection title="Your agents">
          {providers.map((p) => (
            <AgentListRow
              key={p.id}
              provider={p}
              isDefault={p.id === state.selected}
              onOpen={() => onSelect(p.id)}
              onEnabled={(enabled) => update({ [p.id]: { enabled } })}
            />
          ))}
        </SettingsSection>
      ) : (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-10 text-center">
          <AgentIcon className="size-7 text-muted-foreground" />
          <div className="space-y-1">
            <p className="text-sm text-foreground">No agents yet</p>
            <p className="max-w-80 text-body text-pretty text-muted-foreground">
              Add the agents you work with, then chat with any of them beside your mail.
            </p>
          </div>
          {state.kinds.length > 0 ? (
            <AddAgentMenu onAdded={onSelect} kinds={state.kinds} label="Add an agent" />
          ) : null}
        </div>
      )}
      <ChatSection>
        {providers.length > 0 ? (
          <SettingsRow
            {...searchableSetting("agent-providers")}
            description="The agent a new chat runs on. You can switch in the chat's agent picker."
            control={
              <SettingsSelect
                value={state.selected ?? ""}
                onValueChange={(selected) => update({ selected })}
                options={choices.map((p) => ({ value: p.id, label: p.name }))}
                ariaLabel="New chats start with"
              />
            }
          />
        ) : null}
      </ChatSection>
      <AutoSettleSection />
      {features.localAgents ? <ConnectedAgentsSection /> : null}
    </SettingsPageContainer>
  );
}

function AgentListRow({
  provider,
  isDefault,
  onEnabled,
  onOpen,
}: {
  provider: ProviderSnapshot;
  isDefault: boolean;
  onEnabled: (enabled: boolean) => void;
  onOpen: () => void;
}) {
  const needsAttention = providerNeedsAttention(provider);
  return (
    <div
      data-slot="settings-row"
      className="group relative flex items-center gap-3 px-4 py-3 hover:bg-foreground/[0.03]"
    >
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Set up ${provider.name}`}
        className="absolute inset-0 cursor-pointer rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-inset"
      />
      <span
        className={cn(
          "pointer-events-none flex min-w-0 flex-1 items-center gap-3",
          !provider.enabled && "opacity-60",
        )}
      >
        <AgentPicture provider={provider} size="sm" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm text-foreground">{provider.name}</span>
            {isDefault ? (
              <span className="shrink-0 rounded-sm bg-muted/60 px-1 py-0.5 text-3xs leading-none text-muted-foreground">
                Default
              </span>
            ) : null}
          </span>
          <span className="mt-0.5 flex items-center gap-1.5 text-body leading-[18px] text-muted-foreground">
            {needsAttention ? <AgentStatusDot status={provider.status} /> : null}
            <span className="line-clamp-1">
              {kindName(provider.kind)} · {providerSummary(provider).headline}
            </span>
          </span>
        </span>
      </span>
      <span className="relative flex shrink-0 items-center gap-3">
        <Switch
          checked={provider.enabled}
          onCheckedChange={(checked: boolean) => onEnabled(Boolean(checked))}
          aria-label={`${provider.enabled ? "Turn off" : "Turn on"} ${provider.name}`}
        />
        <ChevronRightIcon className="pointer-events-none size-4 text-muted-foreground" />
      </span>
    </div>
  );
}

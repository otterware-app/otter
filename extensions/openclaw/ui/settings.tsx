import {
  ModelsSection,
  Command,
  osNames,
  siteOrigin,
  searchableSetting,
  type AgentSettingsProps,
} from "@otter/otter-web/extension-kit";
import { Button } from "@otter/ui/components/button";
import { Switch } from "@otter/ui/components/switch";
import { disabledAgents } from "@otter/extension-agents/client/agent-providers";

import {
  gatewayAgentPatch,
  useOpenClawConnection,
  type OpenClawConnection,
} from "../shared/connect";
import { OpenClawDeliveries } from "./deliveries";
import { OpenClawAgents } from "./models";
import { SettingsRow, SettingsSection } from "@otter/ui/components/settings";
import { Input } from "@otter/ui/components/input";

type ConnectionProps = { connection: OpenClawConnection };

const { device } = osNames;

function SetupSteps({ host }: { host: string }) {
  return (
    <SettingsSection
      title="Set up"
      description={`Run these on the computer where OpenClaw runs. This ${device} reaches it over Tailscale, so it needs Tailscale too, on the same tailnet.`}
    >
      <SettingsRow
        title="1. Serve the gateway on your tailnet"
        description="Skip this if it already runs with Tailscale Serve. Its address becomes wss://<computer>.<tailnet>.ts.net."
      >
        <Command value="openclaw config set gateway.tailscale.mode serve" />
        <Command value="openclaw gateway restart" />
      </SettingsRow>
      {siteOrigin ? (
        <SettingsRow
          title="2. Allow Otter on the web"
          description="Browsers may only connect from sites the gateway allows. This keeps the gateway's own Control UI allowed; add any other sites you allowed before."
        >
          <Command
            value={`openclaw config set gateway.controlUi.allowedOrigins '${JSON.stringify([
              `https://${host || "<computer>.<tailnet>.ts.net"}`,
              siteOrigin,
            ])}'`}
          />
        </SettingsRow>
      ) : null}
      <SettingsRow
        title={`${siteOrigin ? 3 : 2}. Make a setup code`}
        description="Paste it below. It holds the gateway's address and works once, for 10 minutes."
      >
        <Command value="openclaw qr --setup-code-only --limited" />
      </SettingsRow>
    </SettingsSection>
  );
}

function TokenRows({ connection }: ConnectionProps) {
  const { settings, url, setUrl, token, setToken } = connection;
  return (
    <>
      <SettingsRow
        title="Gateway address"
        description="wss://<computer>.<tailnet>.ts.net"
        control={
          <Input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={settings.url ? "Change address" : "computer.tailnet.ts.net"}
            aria-label="OpenClaw gateway address"
            className="@min-[32rem]/settings-row:w-56"
          />
        }
      />
      <SettingsRow
        title="Gateway token"
        description="gateway.auth.token, which this prints on the gateway's computer. It stays on this device."
        control={
          <Input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="Token"
            aria-label="OpenClaw gateway token"
            className="@min-[32rem]/settings-row:w-56"
          />
        }
      >
        <Command value={`node -p "require('$(openclaw config file)').gateway.auth.token"`} />
      </SettingsRow>
    </>
  );
}

function SetupCodeRow({ connection: { code, setCode } }: ConnectionProps) {
  return (
    <SettingsRow
      title="Setup code"
      description="From openclaw qr --setup-code-only."
      control={
        <Input
          type="password"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="Paste setup code"
          aria-label="OpenClaw setup code"
          className="@min-[32rem]/settings-row:w-56"
        />
      }
    />
  );
}

function ConnectRow({ connection }: ConnectionProps) {
  const { settings, useToken, setUseToken, saving, connect } = connection;
  const action = settings.url ? "Reconnect" : "Connect";
  return (
    <SettingsRow
      title={action}
      description={
        <>
          Connects this {device} to the gateway. The first time, you approve it there.{" "}
          <button
            type="button"
            className="underline underline-offset-2 hover:text-foreground"
            onClick={() => setUseToken(!useToken)}
          >
            {useToken ? "Use a setup code instead" : "Use the gateway token instead"}
          </button>
        </>
      }
      control={
        <Button size="sm" variant="primary" disabled={saving} onClick={() => void connect()}>
          {saving ? "Connecting…" : action}
        </Button>
      }
    />
  );
}

function ApprovalRow({ request }: { request: string }) {
  return (
    <SettingsRow
      title={`Approve this ${device}`}
      description={`The gateway is waiting for you to approve this ${device}. Run this on its computer; Otter connects as soon as you do.`}
    >
      <Command value={`openclaw devices approve ${request}`} />
    </SettingsRow>
  );
}

function FullAccessRow({ connection }: ConnectionProps) {
  const { settings, asking, allowFullAccess } = connection;
  const { request } = settings.fullAccess;
  if (request)
    return (
      <SettingsRow
        title="Full access"
        description="The gateway is waiting for you to approve it. Run this on its computer; Otter reconnects with full access once you do."
      >
        <Command value={`openclaw devices approve ${request}`} />
      </SettingsRow>
    );
  return (
    <SettingsRow
      title="Full access"
      description={`This ${device} was paired with less than OpenClaw's own apps have, so the agent won't use your devices (its nodes tool) for what you ask here, its questions may not reach you, and Otter can't change which models it uses. Allowing it asks the gateway for full access, and you approve it there.`}
      control={
        <Button size="sm" disabled={asking} onClick={() => void allowFullAccess()}>
          {asking ? "Asking…" : "Allow"}
        </Button>
      }
    />
  );
}

function OwnerRow({ connection: { asking, allowOwner } }: ConnectionProps) {
  return (
    <SettingsRow
      title="Send as the gateway's owner"
      description="The agent doesn't know which Otter chats it can post to. Allowing this lists Otter as one of the gateway's owners (commands.ownerAllowFrom), as you would your own Telegram account, so what you send goes through Otter's channel and the scheduled tasks a chat makes report back to it, and lets Otter's plugin tell the agent where it can deliver: this chat, or a new chat each time."
      control={
        <Button size="sm" disabled={asking} onClick={() => void allowOwner()}>
          {asking ? "Allowing…" : "Allow"}
        </Button>
      }
    />
  );
}

function ConnectionSection({ connection }: ConnectionProps) {
  const { settings, connected, useToken } = connection;
  const { url, pairingRequest, fullAccess, owner } = settings;
  return (
    <SettingsSection {...searchableSetting("openclaw-connection")}>
      {url ? (
        <SettingsRow
          title="Gateway"
          description={<span className="font-mono text-xs">{url}</span>}
        />
      ) : null}
      {useToken ? <TokenRows connection={connection} /> : <SetupCodeRow connection={connection} />}
      <ConnectRow connection={connection} />
      {pairingRequest ? <ApprovalRow request={pairingRequest} /> : null}
      {connected && fullAccess.allowed === false ? <FullAccessRow connection={connection} /> : null}
      {connected && owner === false ? <OwnerRow connection={connection} /> : null}
    </SettingsSection>
  );
}

type AgentSwitchesProps = Pick<AgentSettingsProps, "provider" | "update">;

function AgentSwitches({ provider, update }: AgentSwitchesProps) {
  return (
    <SettingsSection
      title="Agents"
      description="An agent turned off isn't offered for new chats, and its chats wait until it's back on. The same on every device."
    >
      {provider.models.map((m) => (
        <SettingsRow
          key={m.slug}
          title={m.name}
          control={
            <Switch
              aria-label={`Use ${m.name}`}
              checked={!disabledAgents(provider).includes(m.slug)}
              onCheckedChange={(on) => update(gatewayAgentPatch(provider, m.slug, on))}
            />
          }
        />
      ))}
    </SettingsSection>
  );
}

export function OpenClawSettings({ provider, update }: AgentSettingsProps) {
  const connection = useOpenClawConnection(provider);
  const { connected, settings, host } = connection;
  return (
    <>
      {connected ? null : <SetupSteps host={host} />}
      <ConnectionSection connection={connection} />
      {connected && provider.models.length > 0 ? (
        <AgentSwitches provider={provider} update={update} />
      ) : null}
      {connected ? <OpenClawDeliveries /> : null}
      {connected ? (
        <OpenClawAgents
          key={settings.fullAccess.allowed ? "full" : "limited"}
          agent={provider.id}
        />
      ) : null}
      {connected ? (
        <ModelsSection
          provider={provider}
          selectedModel={provider.settings.model}
          onPick={(model) => update({ [provider.id]: { model } })}
        />
      ) : null}
    </>
  );
}

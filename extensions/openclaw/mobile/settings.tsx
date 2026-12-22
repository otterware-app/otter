import { channelLastSent, useAgentChannels } from "@otter/extension-agents/client/agent-channels";
import { enabledModels } from "@otter/extension-agents/client/agent-providers";
import { agentApi } from "@otter/extension-agents/client/api";
import type { AgentSettingsControls, AgentSettingsProps } from "@otter/mobile/extension-kit";
import { Button } from "@otter/ui-native/components/button";
import { SettingsField } from "@otter/ui-native/components/settings-field";
import {
  SettingsButton,
  SettingsCell,
  SettingsRow,
  SettingsSection,
} from "@otter/ui-native/components/settings";
import { Text } from "@otter/ui-native/components/text";
import { useTheme } from "@otter/ui-native/theme";
import { useEffect, useRef } from "react";
import { View } from "react-native";

import {
  deliveryCommands,
  gatewayHost,
  openClawSettings,
  type OpenClawConnection,
  setupCodeUrl,
  useOpenClawConnection,
} from "../shared/connect";

type Scan = AgentSettingsControls["scan"];

function GatewaySection({ provider, update, controls }: AgentSettingsProps) {
  const settings = openClawSettings(provider);
  const models = enabledModels(provider).filter((m) => m.slug);
  return (
    <SettingsSection>
      <SettingsRow title="Gateway" icon="network" value={gatewayHost(settings.url)} />
      {models.length > 0 ? (
        <controls.PickerRow
          title="Agent"
          value={settings.model}
          options={[
            { value: "", label: "The gateway's default" },
            ...models.map((m) => ({ value: m.slug, label: m.name })),
          ]}
          onChange={(model) => update({ [provider.id]: { model } })}
        />
      ) : null}
    </SettingsSection>
  );
}

function FullAccessSection({
  name,
  connection: { asking, allowFullAccess },
}: {
  name: string;
  connection: OpenClawConnection;
}) {
  return (
    <SettingsSection
      footer={`Without it, ${name} can't use your devices from here, and its questions may not reach you.`}
    >
      <SettingsButton
        title={asking ? "Asking…" : "Allow full access"}
        disabled={asking}
        onPress={() => void allowFullAccess()}
      />
    </SettingsSection>
  );
}

function ConnectedSettings({
  connection,
  ...props
}: AgentSettingsProps & { connection: OpenClawConnection }) {
  const { copy } = props.controls;
  const { allowed, request } = connection.settings.fullAccess;
  return (
    <>
      <GatewaySection {...props} />
      {allowed === false && request ? (
        <Approve title="Approve full access on the gateway:" request={request} copy={copy} />
      ) : null}
      {allowed === false && !request ? (
        <FullAccessSection name={props.provider.name} connection={connection} />
      ) : null}
      <OpenClawDeliveries copy={copy} />
    </>
  );
}

function PairingSettings({
  providerId,
  request,
  copy,
}: {
  providerId: string;
  request: string;
  copy: AgentSettingsControls["copy"];
}) {
  return (
    <>
      <Approve title="Approve this iPhone on the gateway:" request={request} copy={copy} />
      <SettingsSection>
        <SettingsButton
          title="Check again"
          onPress={() => void agentApi.refreshProviders(providerId).catch(() => {})}
        />
      </SettingsSection>
    </>
  );
}

function SetupCodeSection({
  connection: { settings, code, setCode, useToken, saving },
  scan,
  connectWith,
}: {
  connection: OpenClawConnection;
  scan: Scan;
  connectWith: (code: string) => void;
}) {
  return (
    <SettingsSection
      title={settings.url ? "Connect on this iPhone" : undefined}
      footer="Scan the QR code from the gateway's Pair a device screen or openclaw qr, or paste a code from openclaw qr --setup-code-only. Then approve this iPhone on the gateway."
    >
      {settings.url ? (
        <SettingsRow title="Gateway" icon="network" value={gatewayHost(settings.url)} />
      ) : null}
      <SettingsRow
        title="Scan QR code"
        icon="qrcode.viewfinder"
        chevron={false}
        onPress={() =>
          void scan({
            prompt: "Point your camera at the gateway's pairing QR code.",
            invalid:
              "That isn't an OpenClaw setup code. Scan the QR code from Pair a device or openclaw qr.",
            accepts: (scannedCode) => setupCodeUrl(scannedCode) !== "",
          }).then((scannedCode) => {
            if (scannedCode) connectWith(scannedCode);
          })
        }
      />
      <SettingsField placeholder="Setup code" value={code} onChangeText={setCode} secret />
      <SettingsButton
        title={saving && !useToken ? "Connecting…" : "Connect"}
        disabled={!code.trim() || saving}
        onPress={() => connectWith(code)}
      />
    </SettingsSection>
  );
}

function TokenSection({ connection }: { connection: OpenClawConnection }) {
  const { settings, useToken, setUseToken, url, setUrl, token, setToken, saving, connect } =
    connection;
  const canConnect = Boolean((url.trim() || settings.url) && token.trim()) && !saving;
  return (
    <SettingsSection>
      <SettingsButton
        title={useToken ? "Use a setup code" : "Use the gateway's token instead"}
        onPress={() => setUseToken(!useToken)}
      />
      {useToken ? (
        <SettingsField
          placeholder={settings.url || "wss://computer.tailnet.ts.net"}
          value={url}
          onChangeText={setUrl}
          url
        />
      ) : null}
      {useToken ? (
        <SettingsField placeholder="Gateway token" value={token} onChangeText={setToken} secret />
      ) : null}
      {useToken ? (
        <SettingsButton
          title={saving ? "Connecting…" : "Connect with the token"}
          disabled={!canConnect}
          onPress={() => void connect()}
        />
      ) : null}
    </SettingsSection>
  );
}

export function OpenClawSettings(props: AgentSettingsProps) {
  const { provider, controls } = props;
  const connection = useOpenClawConnection(provider);
  const { settings, connected, code, setCode, useToken, setUseToken, connect } = connection;
  const connectAfterRender = useRef(false);

  useEffect(() => {
    if (!connectAfterRender.current) return;
    connectAfterRender.current = false;
    void connect();
  });
  const connectWith = (next: string) => {
    if (next === code && !useToken) return void connect();
    connectAfterRender.current = true;
    setUseToken(false);
    setCode(next);
  };

  if (connected) return <ConnectedSettings {...props} connection={connection} />;
  if (settings.pairingRequest)
    return (
      <PairingSettings
        providerId={provider.id}
        request={settings.pairingRequest}
        copy={controls.copy}
      />
    );
  return (
    <>
      <SetupCodeSection connection={connection} scan={controls.scan} connectWith={connectWith} />
      <TokenSection connection={connection} />
    </>
  );
}

/** A request the gateway waits on you to approve there, and the command that does. */
function Approve({
  title,
  request,
  copy,
}: {
  title: string;
  request: string;
  copy: AgentSettingsControls["copy"];
}) {
  const theme = useTheme();
  const command = `openclaw devices approve ${request}`;
  return (
    <SettingsSection>
      <View style={{ padding: 16, gap: 6 }}>
        <Text size="base">{title}</Text>
        <Text
          selectable
          size="body"
          color="mutedForeground"
          style={{ fontFamily: theme.fonts.mono }}
        >
          {command}
        </Text>
      </View>
      <SettingsButton title="Copy the command" onPress={() => copy(command)} />
    </SettingsSection>
  );
}

/** Lets the gateway send what its agents deliver to Otter (extensions/openclaw/gateway). */
function OpenClawDeliveries({ copy }: { copy: AgentSettingsControls["copy"] }) {
  const theme = useTheme();
  const { channels, made, busy, signedOut, make, remove } = useAgentChannels(
    "OpenClaw",
    (c) => c.label !== "Hermes",
  );
  return (
    <SettingsSection
      title="Messages from your agents"
      footer="What OpenClaw sends to Otter arrives as a chat with that agent and notifies you."
    >
      {signedOut ? (
        <SettingsRow title="Sign in to your Otter account" />
      ) : (
        [
          ...(channels ?? []).map((c) => (
            <SettingsCell key={c.id}>
              <View style={{ flex: 1, gap: 1 }}>
                <Text size="base" numberOfLines={1}>
                  {c.label}
                </Text>
                <Text size="sm" color="mutedForeground" numberOfLines={1}>
                  {channelLastSent(c)}
                </Text>
              </View>
              <Button title="Remove" size="sm" onPress={() => void remove(c.id)} />
            </SettingsCell>
          )),
          made ? (
            <View key="made" style={{ padding: 16, gap: 6 }}>
              <Text size="base">Run these on the gateway's computer</Text>
              <Text size="sm" color="mutedForeground">
                The token is shown only now. Then send a job here with --announce --channel otter
                --to chat:new (a new chat each time), or --to chat:&lt;session key&gt; for one chat.
              </Text>
              {deliveryCommands(made).map((command) => (
                <Text
                  key={command}
                  selectable
                  size="body"
                  color="mutedForeground"
                  style={{ fontFamily: theme.fonts.mono }}
                >
                  {command}
                </Text>
              ))}
            </View>
          ) : null,
          made ? (
            <SettingsButton
              key="copy"
              title="Copy the commands"
              onPress={() => copy(deliveryCommands(made).join("\n"))}
            />
          ) : (
            <SettingsButton
              key="make"
              title={busy ? "Setting up…" : channels?.length ? "Set up another gateway" : "Set up"}
              disabled={busy}
              onPress={() => void make()}
            />
          ),
        ]
      )}
    </SettingsSection>
  );
}

import { agentApi } from "../../client/api";
import type { AgentAccess, ConnectedAgent } from "@otter/contracts/agent-tokens";
import { Field } from "@otter/ui/components/field";
import { SettingsSelect } from "@otter/ui/components/settings";
import { Text } from "@otter/ui/components/text";
import { toast } from "@otter/ui/components/toast";
import { Toggle, ToggleGroup } from "@otter/ui/components/toggle-group";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AgentTokensSection } from "./agent-tokens-section";
import { searchableSetting } from "@otter/otter-web/extension-kit/settings/settings-catalog";

const AGENT_ACCESS: { value: AgentAccess; label: string; description: string }[] = [
  {
    value: "read-only",
    label: "Read only",
    description: "Reads your mail and calendars. Changes nothing.",
  },
  {
    value: "safe",
    label: "Safe",
    description:
      "Anything you can undo: archive, label, trash, drafts. Never sends or deletes for good.",
  },
  {
    value: "full-access",
    label: "Full access",
    description: "Anything, sending mail and calendar invitations included.",
  },
];

const AGENT_COMMANDS: { agent: string; text: (url: string, token: string) => string }[] = [
  {
    agent: "Claude Code",
    text: (url, token) =>
      `claude mcp remove --scope user otter-mail >/dev/null 2>&1; claude mcp add --scope user --transport http otter ${url} --header "Authorization: Bearer ${token}"`,
  },
  {
    agent: "Codex",
    text: (url, token) =>
      `codex mcp remove otter-mail >/dev/null 2>&1; codex mcp remove otter >/dev/null 2>&1; printf '\\n[mcp_servers.otter]\\nurl = "${url}"\\nhttp_headers = { Authorization = "Bearer ${token}" }\\n' >> ~/.codex/config.toml`,
  },
  {
    agent: "Cursor",
    text: (url, token) =>
      `open 'cursor://anysphere.cursor-deeplink/mcp/install?name=otter&config=${btoa(JSON.stringify({ url, headers: { Authorization: `Bearer ${token}` } }))}'`,
  },
];

/**
 * Agents on this Mac that Otter doesn't run (Claude Code, Cursor, …) get
 * its tools at the Mac app's MCP server with a token made here, each with as
 * much access as it's given. Nothing asks again: making the token was the
 * user's say.
 */
export function ConnectedAgentsSection() {
  const qc = useQueryClient();
  const [access, setAccess] = useState<AgentAccess>("safe");
  const change = useMutation({
    mutationFn: ({ id, access }: { id: string; access: AgentAccess }) =>
      agentApi.setConnectedAgentAccess(id, access),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["mcp:agents"] }),
    onError: (error) =>
      toast.error(`Could not save: ${error instanceof Error ? error.message : String(error)}`),
  });
  return (
    <AgentTokensSection<ConnectedAgent>
      {...searchableSetting("connected-agents")}
      description="Claude Code, Codex, Cursor or any agent that speaks MCP can use your mail, calendars and views while Otter is open."
      queryKey="mcp:agents"
      list={agentApi.connectedAgents}
      create={(name) => agentApi.addConnectedAgent(name, access)}
      revoke={agentApi.removeConnectedAgent}
      defaultName="Claude Code"
      newTokenFields={
        <Field label="Access" orientation="vertical">
          <ToggleGroup
            aria-label="Access"
            className="w-full"
            value={[access]}
            onValueChange={(next) => {
              if (next[0]) setAccess(next[0] as AgentAccess);
            }}
          >
            {AGENT_ACCESS.map((option) => (
              <Toggle key={option.value} value={option.value} className="flex-1">
                {option.label}
              </Toggle>
            ))}
          </ToggleGroup>
          <Text variant="small" color="secondary">
            {AGENT_ACCESS.find((o) => o.value === access)?.description}
          </Text>
        </Field>
      }
      renderControl={(agent) => (
        <SettingsSelect
          value={agent.access}
          onValueChange={(next) => change.mutate({ id: agent.id, access: next as AgentAccess })}
          options={AGENT_ACCESS}
          ariaLabel={`${agent.name}'s access`}
        />
      )}
      commands={AGENT_COMMANDS}
    />
  );
}

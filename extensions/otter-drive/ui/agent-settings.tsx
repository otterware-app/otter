import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CopyIcon, KeyRoundIcon } from "lucide-react";
import { useState } from "react";
import { Button, IconButton } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { Input } from "@otter/ui/components/input";
import { SettingsRow, SettingsSection } from "@otter/ui/components/settings";
import { toast } from "@otter/ui/components/toast";

import { driveApi } from "../shared/api";
import { when } from "../shared/documents";
import { errorText } from "../shared/hooks";
import { copy } from "./clipboard";

const COMMANDS = [
  {
    title: "Install the CLI",
    description: "Node.js 24 or newer.",
    command: "npm install --global otterdrive",
  },
  {
    title: "Sign in",
    description: "Approves the computer in the browser.",
    command: "otterdrive auth login --url https://drive.otterware.app",
  },
  {
    title: "Teach your agent",
    description: "The otterdrive skill, for Codex, Claude Code and others.",
    command: "npx skills@latest add otterware-app/otter-drive --skill otterdrive",
  },
];

function CopyField({ value, done }: { value: string; done: string }) {
  return (
    <div className="mt-2 mb-1.5 flex items-center gap-1.5 rounded-lg border border-border bg-muted/40 py-1 ps-2.5 pe-1">
      <code className="min-w-0 flex-1 truncate font-mono text-xs text-foreground select-all">
        {value}
      </code>
      <IconButton
        label="Copy"
        size="icon-xs"
        onClick={() => copy(value, done)}
        className="rounded-md"
      >
        <CopyIcon />
      </IconButton>
    </div>
  );
}

export function AgentsSection() {
  const qc = useQueryClient();
  const keys = useQuery({
    queryKey: ["otter-drive", "api-keys"],
    queryFn: driveApi.apiKeys,
    retry: false,
  });
  const [name, setName] = useState("Agent");
  const [created, setCreated] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<{ id: string; name: string | null } | null>(null);
  const create = async () => {
    setCreating(true);
    try {
      setCreated((await driveApi.createApiKey(name)).key);
      await qc.invalidateQueries({ queryKey: ["otter-drive", "api-keys"] });
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setCreating(false);
    }
  };
  return (
    <>
      <SettingsSection
        title="Agents"
        description="Agents publish and edit documents with the otterdrive CLI, signed in as you or with an API key."
      >
        {COMMANDS.map((c) => (
          <SettingsRow key={c.title} title={c.title} description={c.description}>
            <CopyField value={c.command} done="Command copied" />
          </SettingsRow>
        ))}
      </SettingsSection>
      <SettingsSection
        title="API keys"
        description="For an agent that runs on its own: give it a key through the environment (OTTERDRIVE_TOKEN), never in a prompt."
      >
        <SettingsRow
          title="New key"
          description="It can read, upload and edit documents you can access."
          control={
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void create();
              }}
            >
              <Input
                aria-label="Key name"
                className="w-40"
                value={name}
                maxLength={80}
                onChange={(e) => setName(e.target.value)}
              />
              <Button size="sm" type="submit" disabled={creating || !name.trim()}>
                {creating ? "Creating…" : "Create key"}
              </Button>
            </form>
          }
        >
          {created ? (
            <>
              <p className="mt-2 text-body text-warning-foreground">
                Copy it now: it won't be shown again.
              </p>
              <CopyField value={created} done="Key copied" />
            </>
          ) : null}
        </SettingsRow>
        {keys.error ? (
          <SettingsRow title="Couldn't load your keys" description={errorText(keys.error)} />
        ) : !keys.data ? (
          <SettingsRow title="Loading…" />
        ) : (
          keys.data.map((k) => (
            <SettingsRow
              key={k.id}
              title={
                <span className="flex items-center gap-2">
                  <KeyRoundIcon className="size-4 text-muted-foreground" />
                  {k.name ?? "Unnamed key"}
                </span>
              }
              description={
                <>
                  <code className="font-mono">{k.start ?? "otw_"}…</code> · created{" "}
                  {when(k.createdAt)}
                </>
              }
              control={
                <Button size="sm" variant="ghost" onClick={() => setRevoking(k)}>
                  Revoke
                </Button>
              }
            />
          ))
        )}
      </SettingsSection>
      {revoking ? (
        <Dialog
          open
          title={`Revoke ${revoking.name ?? "this key"}?`}
          description="Agents using it stop working at once."
          onOpenChange={(open) => !open && setRevoking(null)}
          confirmLabel="Revoke"
          confirmVariant="destructive"
          onConfirm={async () => {
            try {
              await driveApi.revokeApiKey(revoking.id);
            } catch (error) {
              toast.error(errorText(error));
              throw error;
            }
            await qc.invalidateQueries({ queryKey: ["otter-drive", "api-keys"] });
            toast.success(`Revoked ${revoking.name ?? "the key"}`);
          }}
        />
      ) : null}
    </>
  );
}

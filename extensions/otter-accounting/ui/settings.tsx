import { useOpenWorkspace } from "@otter/otter-web/extension-kit";
import { Button } from "@otter/ui/components/button";
import { SettingsRow, SettingsSection } from "@otter/ui/components/settings";
import { toast } from "@otter/ui/components/toast";
import { useNavigate } from "@tanstack/react-router";

import { accountingApi, type Workspace } from "../shared/api";
import { locationOf } from "../shared/filters";
import { errorText, useAccountingStatus, useBankApplication, useWorkspaces } from "../shared/hooks";
import { useAccountingAction } from "./actions";
import { openDialog } from "./dialog-state";

const KIND_TEXT: Record<Workspace["kind"], string> = {
  personal: "Personal",
  holding: "Holding",
};
const ROLE_TEXT: Record<Workspace["role"], string> = {
  owner: "yours",
  editor: "you can edit",
  viewer: "you can view",
};

export function OtterAccountingSettingsPane() {
  const status = useAccountingStatus();
  const connected = status.data?.connected === true;
  const workspaces = useWorkspaces(connected);
  const application = useBankApplication(connected);
  const navigate = useNavigate();
  const openWorkspace = useOpenWorkspace();

  const run = useAccountingAction();
  const save = (workspace: Workspace) =>
    void run(
      () => accountingApi.exportFile(workspace.id, { format: "json" }),
      (saved) => saved && toast.success(`Exported ${workspace.name}`),
    );

  if (status.data && !connected)
    return (
      <SettingsSection title="Otter account">
        <SettingsRow
          title="Sign in to Otter"
          description="Accounting is part of your Otter account: its workspaces follow you to each device."
          control={
            <Button
              size="sm"
              onClick={() =>
                void navigate({
                  to: "/settings/$pane/$item",
                  params: { pane: "accounts", item: "otter" },
                })
              }
            >
              Sign in to Otter
            </Button>
          }
        />
      </SettingsSection>
    );

  return (
    <>
      <SettingsSection
        title="Bank connections"
        description="Banks are reached through Enable Banking, a licensed service, as an application that is yours: free for your own accounts. Set it up once, for every workspace you own."
      >
        <SettingsRow
          title="Your Enable Banking application"
          description={
            application.data?.appId
              ? `Set: ${application.data.appId}`
              : "Not set up yet. Connect bank asks for it too."
          }
          control={
            <Button size="sm" onClick={() => openDialog({ type: "bankApplication" })}>
              {application.data?.appId ? "Change…" : "Set up…"}
            </Button>
          }
        />
      </SettingsSection>
      <SettingsSection
        title="Workspaces"
        description="Each has its own accounts, ledger, categories and exports. Nothing in one counts in another."
      >
        {(workspaces.data ?? []).map((workspace) => (
          <SettingsRow
            key={workspace.id}
            title={workspace.name}
            description={`${KIND_TEXT[workspace.kind]} · ${ROLE_TEXT[workspace.role]}`}
            control={
              <div className="flex items-center gap-1.5">
                <Button size="sm" variant="ghost-muted" onClick={() => save(workspace)}>
                  Export
                </Button>
                {workspace.role === "owner" ? (
                  <Button
                    size="sm"
                    variant="ghost-muted"
                    onClick={() => openDialog({ type: "workspace", workspace })}
                  >
                    Rename
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  onClick={() =>
                    openWorkspace("accounting", { location: locationOf(workspace.id) })
                  }
                >
                  Open
                </Button>
              </div>
            }
          />
        ))}
        {workspaces.error && !workspaces.data ? (
          <SettingsRow
            title="Accounting can't be reached"
            description={errorText(workspaces.error)}
          />
        ) : null}
        <SettingsRow
          title="New workspace"
          description="For a company you hold, a flat you share, a project."
          control={
            <Button
              size="sm"
              onClick={() =>
                openDialog({
                  type: "workspace",
                  onCreated: (id) => openWorkspace("accounting", { location: id }),
                })
              }
            >
              New workspace…
            </Button>
          }
        />
      </SettingsSection>
    </>
  );
}

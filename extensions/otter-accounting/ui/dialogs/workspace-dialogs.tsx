import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import { ToggleGroup, ToggleGroupItem } from "@otter/ui/components/toggle-group";
import { useState } from "react";
import { accountingApi, type Workspace } from "../../shared/api";
import { useRefresh } from "../../shared/hooks";
import { useDialogActions } from "../actions";

export function WorkspaceDialog({
  workspace,
  onCreated,
}: {
  workspace?: Workspace;
  onCreated?: (id: string) => void;
}) {
  const refresh = useRefresh();
  const [name, setName] = useState(workspace?.name ?? "");
  const [kind, setKind] = useState<Workspace["kind"]>("personal");
  const { pending, close, current, submit } = useDialogActions();
  const save = () =>
    submit(async () => {
      if (workspace) await accountingApi.renameWorkspace(workspace.id, name.trim());
      else {
        const created = await accountingApi.createWorkspace({ name: name.trim(), kind });
        if (current()) onCreated?.(created.id);
      }
      if (current()) await refresh();
    });
  return (
    <Dialog
      open
      title={workspace ? "Rename workspace" : "New workspace"}
      description={
        workspace
          ? undefined
          : "A workspace has its own accounts, ledger, categories and exports. Nothing in it counts in another."
      }
      onOpenChange={(open) => !open && close()}
      confirmLabel={workspace ? "Rename" : "Create"}
      confirmDisabled={!name.trim() || pending}
      onConfirm={save}
    >
      <div className="flex flex-col gap-4">
        <Field label="Name">
          <Input
            autoFocus
            value={name}
            maxLength={120}
            placeholder={kind === "holding" ? "Holding" : "Flat"}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        {workspace ? null : (
          <Field
            label="For"
            description={
              kind === "holding"
                ? "A company's money: its categories are a company's, and it is never yours to spend."
                : "Your own money, or what you share with others."
            }
          >
            <ToggleGroup
              variant="segmented"
              value={[kind]}
              onValueChange={(value: string[]) =>
                value[0] && setKind(value[0] as Workspace["kind"])
              }
            >
              <ToggleGroupItem value="personal">Personal</ToggleGroupItem>
              <ToggleGroupItem value="holding">Holding</ToggleGroupItem>
            </ToggleGroup>
          </Field>
        )}
      </div>
    </Dialog>
  );
}

export function DeleteWorkspaceDialog({
  workspace,
  onDeleted,
}: {
  workspace: Workspace;
  onDeleted: () => void;
}) {
  const refresh = useRefresh();
  const [typed, setTyped] = useState("");
  const { pending, close, current, submit } = useDialogActions();
  return (
    <Dialog
      open
      title={`Delete ${workspace.name}?`}
      description="Its accounts, every entry and their history are deleted for good, for everyone. Export the workspace first if you may need it."
      onOpenChange={(open) => !open && close()}
      confirmLabel="Delete workspace"
      confirmVariant="destructive"
      confirmDisabled={typed.trim() !== workspace.name || pending}
      onConfirm={() =>
        submit(async () => {
          await accountingApi.deleteWorkspace(workspace.id);
          if (!current()) return;
          onDeleted();
          await refresh();
        })
      }
    >
      <Field label={`Type “${workspace.name}” to delete it`}>
        <Input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} />
      </Field>
    </Dialog>
  );
}

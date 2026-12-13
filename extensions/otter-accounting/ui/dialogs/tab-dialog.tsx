import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import { useRef, useState } from "react";
import { useDialogActions } from "../actions";
import { accountingApi, type Tab, type Entry, type Workspace } from "../../shared/api";
import { TAB_KINDS } from "../../shared/filters";

/** Someone the workspace settles up with: who, and what kind of owing it is. */
export function TabDialog({
  workspace,
  tab,
  entry,
}: {
  workspace: Workspace;
  tab?: Tab;
  entry?: Entry;
}) {
  const { pending, close, current, save: change } = useDialogActions(workspace.id);
  const [name, setName] = useState(tab?.name ?? "");
  const [kind, setKind] = useState<Tab["kind"]>(
    tab?.kind ?? (workspace.kind === "holding" ? "owner" : "reimbursement"),
  );
  const created = useRef<Tab | null>(null);
  const save = () => {
    const fields = { name: name.trim(), kind };
    if (tab) return change(() => accountingApi.updateTab(workspace.id, tab.id, fields), "Saved");
    return change(async () => {
      if (!entry) return accountingApi.createTab(workspace.id, fields);
      // A retry after the second write fails must attach the existing tab.
      const prior = created.current;
      if (!prior) created.current = (await accountingApi.createTab(workspace.id, fields)).data;
      else if (prior.name !== fields.name || prior.kind !== fields.kind)
        created.current = (await accountingApi.updateTab(workspace.id, prior.id, fields)).data;
      if (!current()) return { batch: null };
      return accountingApi.annotate(workspace.id, [entry.id], { tabId: created.current!.id });
    }, `Added ${fields.name}`);
  };
  return (
    <Dialog
      open
      title={tab ? "Edit" : "Money owed"}
      description={
        tab
          ? undefined
          : "Someone you settle up with. Put entries on them, and Otter keeps what is owed, whichever way."
      }
      onOpenChange={(open) => !open && close()}
      confirmLabel={tab ? "Save" : "Add"}
      confirmDisabled={!name.trim() || pending}
      onConfirm={save}
      destructiveAction={
        tab
          ? {
              label: tab.archived ? "Restore" : "Archive",
              onClick: () =>
                change(
                  () => accountingApi.updateTab(workspace.id, tab.id, { archived: !tab.archived }),
                  tab.archived ? `Restored ${tab.name}` : `Archived ${tab.name}`,
                ).then(close),
            }
          : undefined
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Who">
          <Input
            autoFocus
            value={name}
            maxLength={120}
            placeholder={kind === "owner" ? "Robin's current account" : "Acme"}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="What for" description={TAB_KINDS[kind].hint}>
          <Select
            value={kind}
            items={Object.entries(TAB_KINDS).map(([value, { label }]) => ({ value, label }))}
            onValueChange={(value) => value && setKind(value as Tab["kind"])}
          >
            <SelectTrigger aria-label="What for">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(TAB_KINDS).map(([value, { label }]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>
    </Dialog>
  );
}

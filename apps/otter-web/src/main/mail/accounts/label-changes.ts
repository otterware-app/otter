import { toast } from "@otter/ui/components/toast";
import type { useUpdateLabel, useDeleteLabel } from "@otter/client/mail/hooks";
import type { MailLabel } from "@otter/client/mail/types";
import { captureKeybindingAccount, renameLabelKeybindings } from "../../keybindings/store";
import type { FolderSelection } from "./folders";

export async function renameLabel(
  update: ReturnType<typeof useUpdateLabel>["mutateAsync"],
  accountId: string,
  label: MailLabel,
  name: string,
  operation: "move" | "rename",
) {
  if (!name || name === label.name) return;
  const current = captureKeybindingAccount();
  const result = await update({ accountId, labelId: label.id, name }).catch(() => null);
  if (!current()) return;
  if (!result?.ok) {
    toast.error(`Could not ${operation} the label`);
    return;
  }
  try {
    await renameLabelKeybindings(label.name, name);
  } catch {
    toast.error("Could not update the label shortcut");
  }
}

export async function deleteLabel(
  remove: ReturnType<typeof useDeleteLabel>["mutateAsync"],
  accountId: string,
  labelId: string,
  selection: () => FolderSelection | null,
) {
  const result = await remove({ accountId, labelId }).catch(() => null);
  if (!result?.ok) {
    toast.error("Could not delete the label");
    return;
  }
  const current = selection();
  if (current?.selectedLabelId === labelId) current.onSelectLabel("INBOX");
}

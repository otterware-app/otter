import { Dialog } from "@otter/ui/components/dialog";
import { Text } from "@otter/ui/components/text";
import { useState } from "react";
import { labelMoveCommand } from "@otter/otter-web/extension-kit/keybindings/commands";
import {
  removeKeybinding,
  useKeybindingsState,
} from "@otter/otter-web/extension-kit/keybindings/store";
import {
  KeyControl,
  WarningIcon,
  saveKeybinding,
} from "@otter/otter-web/extension-kit/settings/keybinding-controls";
import { keybindingWarning } from "@otter/otter-web/extension-kit/settings/keybinding-warnings";

export function LabelShortcutDialog({
  labelName,
  onClose,
}: {
  labelName: string | null;
  onClose: () => void;
}) {
  const { rules } = useKeybindingsState();
  const command = labelName ? labelMoveCommand(labelName) : null;
  const existing = rules.find((r) => command !== null && r.command === command) ?? null;
  const [draft, setDraft] = useState<{ key: string } | null>(null);
  if (!command && draft) setDraft(null);
  const key = draft?.key ?? existing?.key ?? "";
  const warning = command && key ? keybindingWarning(rules, { command, key }) : null;
  const segment = labelName?.split("/").pop() ?? "";

  return (
    <Dialog
      open={labelName !== null}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={`Shortcut for “${segment}”`}
      confirmLabel="Save"
      confirmDisabled={!command || !key}
      onConfirm={() => {
        if (!command) return;
        onClose();
        void saveKeybinding({ command, key }, existing ?? undefined);
      }}
      destructiveAction={
        existing
          ? {
              label: "Remove",
              onClick: () => {
                onClose();
                void removeKeybinding(existing);
              },
            }
          : undefined
      }
    >
      <div className="flex items-center justify-between gap-3">
        <Text variant="small" color="secondary">
          Moves the open or selected conversations here: this label is added and the mailbox's label
          and any other labels are taken off.
        </Text>
        <div className="flex shrink-0 items-center gap-1.5">
          <WarningIcon message={warning} />
          <KeyControl
            value={key}
            autoRecord={command !== null && !existing}
            onChange={(next) => setDraft({ key: next })}
          />
        </div>
      </div>
    </Dialog>
  );
}

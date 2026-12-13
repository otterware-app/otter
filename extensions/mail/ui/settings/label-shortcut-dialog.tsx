import { Dialog } from "@otter/ui/components/dialog";
import { Text } from "@otter/ui/components/text";
import { useEffect, useMemo, useState } from "react";
import { IN_MAIL, labelMoveCommand } from "@otter/otter-web/extension-kit/keybindings/commands";
import { parseShortcut } from "@otter/otter-web/extension-kit/keybindings/keys";
import {
  removeKeybinding,
  useKeybindingsState,
} from "@otter/otter-web/extension-kit/keybindings/store";
import {
  KeyControl,
  WarningIcon,
  saveKeybinding,
} from "@otter/otter-web/extension-kit/settings/keybinding-controls";
import {
  keybindingWarning,
  type BindingRow,
} from "@otter/otter-web/extension-kit/settings/keybinding-warnings";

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
  const [key, setKey] = useState("");
  const [recording, setRecording] = useState(false);
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- Reset the local recording/editing session when its binding or dialog changes.
    setKey(existing?.key ?? "");
    setRecording(labelName !== null && !existing);
  }, [labelName, existing]);
  const rows = useMemo<BindingRow[]>(
    () => rules.map((rule, i) => ({ id: `${i}`, rule, source: "Custom" as const })),
    [rules],
  );
  const ownId = existing ? `${rules.indexOf(existing)}` : "__new__";
  const warning = key ? keybindingWarning(rows, ownId, key, existing?.when ?? IN_MAIL) : null;
  const segment = labelName?.split("/").pop() ?? "";

  return (
    <Dialog
      open={labelName !== null}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={`Shortcut for “${segment}”`}
      confirmLabel="Save"
      confirmDisabled={!command || parseShortcut(key) === null}
      onConfirm={() => {
        if (!command) return;
        onClose();
        void saveKeybinding(
          { command, key, when: existing?.when ?? IN_MAIL },
          existing ?? undefined,
        );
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
            recording={recording}
            onRecordingChange={setRecording}
            onChange={setKey}
          />
        </div>
      </div>
    </Dialog>
  );
}

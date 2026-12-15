import { isDraftRow } from "../client/list-keys.ts";
import { useState } from "react";
import { toast } from "@otter/ui/components/toast";
import { useAllAccountLabels } from "../client/hooks.ts";
import { LabelOverlay, type LabelOverlayMode } from "./label-overlay";
import { useCapabilities } from "../client/capabilities.ts";
import { moveToFolder } from "../client/archive.ts";
import { useCommandHandlers } from "@otter/otter-web/extension-kit/keybindings/dispatch";
import { rowLabels } from "../client/rows.ts";
import { beginUndoGroup } from "../client/undo.ts";
import { isMoveSourceLabel } from "./thread-drag";
import { movesToLabel } from "./list-moves";
import type { Triage } from "./use-triage";
import type { ListLabels } from "./use-list-messages";
import { listKey, type ListNavigation } from "./use-list-navigation";

type Props = {
  accountId: string;
  accountIds: string[];
  labels: ListLabels;
  navigation: ListNavigation;
  triage: Triage;
};

export function ListLabelCommands({ accountId, accountIds, labels, navigation, triage }: Props) {
  const { moveContextLabelId, fromFor } = labels;
  const { selectedRow, checkedRows, advanceFrom, clearChecked } = navigation;
  const selectedOwner = selectedRow ? (selectedRow.accountId ?? accountId) : null;
  const selectedCapabilities = useCapabilities(selectedOwner);
  const allLabels = useAllAccountLabels(accountIds);

  const [overlay, setOverlay] = useState<{ mode: LabelOverlayMode; key: string } | null>(null);
  const key = JSON.stringify([navigation.scope, navigation.selectedKey, selectedRow?.threadId]);
  if (overlay && overlay.key !== key) setOverlay(null);
  const labelOverlay = overlay?.mode;

  const handleOverlayPick = (pickedId: string, wasApplied: boolean) => {
    const row = selectedRow;
    if (!row || !labelOverlay) return;
    const owner = row.accountId ?? accountId;
    const target = isDraftRow(row) ? { messageId: row.id } : { threadId: row.threadId || row.id };
    if (labelOverlay === "label" && !selectedCapabilities.multipleLabels) {
      if (wasApplied) return;
      const labels = allLabels.find((l) => l.accountId === owner)?.labels ?? [];
      const move = moveToFolder(rowLabels(row), pickedId, labels);

      if (moveContextLabelId && move.removeLabelIds.includes(moveContextLabelId)) {
        advanceFrom(row);
      }
      triage.modifyRow({
        accountId: owner,
        ...target,
        ...move,
        from: fromFor(owner),
      });
      return;
    }
    if (labelOverlay === "label") {
      triage.modifyRow({
        accountId: owner,
        ...target,
        addLabelIds: wasApplied ? undefined : [pickedId],
        removeLabelIds: wasApplied ? [pickedId] : undefined,
      });
      return;
    }
    const removable =
      moveContextLabelId &&
      isMoveSourceLabel(moveContextLabelId, pickedId, selectedCapabilities.foldersAndCategories);

    if (removable) advanceFrom(row);
    triage.modifyRow({
      accountId: owner,
      ...target,
      addLabelIds: pickedId === moveContextLabelId ? undefined : [pickedId],
      removeLabelIds: removable ? [moveContextLabelId] : undefined,
      from: fromFor(owner),
    });
  };

  useCommandHandlers({
    "message.label": listKey(() => {
      if (!selectedRow) return false;
      setOverlay({ mode: "label", key });
    }),
    "message.move": listKey(() => {
      if (!selectedRow || !moveContextLabelId) return false;
      setOverlay({ mode: "move", key });
    }),
    "label.move": (_event, labelName) => {
      if (!labelName) return false;
      const multi = checkedRows.length > 0;
      const targets = multi ? checkedRows : selectedRow ? [selectedRow] : [];
      if (targets.length === 0) return false;
      const moves = movesToLabel(targets, accountId, allLabels, labelName, moveContextLabelId);
      if (moves.length === 0) {
        toast.error(`No label named “${labelName}” in this account`);
        return;
      }

      if (!multi && moves[0].leavesView) advanceFrom(moves[0].m);
      if (multi) beginUndoGroup(moves.length);
      for (const { m, owner, targetId, remove } of moves) {
        triage.modifyRow({
          accountId: owner,
          ...(isDraftRow(m) ? { messageId: m.id } : { threadId: m.threadId || m.id }),
          addLabelIds: [targetId],
          removeLabelIds: remove.length > 0 ? remove : undefined,
          from: fromFor(owner),
        });
      }
      if (multi) clearChecked();
    },
  });

  return (
    <LabelOverlay
      open={labelOverlay != null}
      onOpenChange={(o) => {
        if (!o) setOverlay(null);
      }}
      mode={labelOverlay ?? "label"}
      accountId={selectedOwner}
      appliedLabelIds={selectedRow ? rowLabels(selectedRow) : []}
      currentLabelId={moveContextLabelId}
      onPick={handleOverlayPick}
    />
  );
}

import type { MailLabel, MessageSummary } from "@otter/client/mail/types";
import { rowLabels } from "@otter/client/mail/rows";
import { isMoveSourceLabel } from "./thread-drag";

/** Resolve a label shortcut by name separately in each selected mailbox. */
export function movesToLabel(
  targets: MessageSummary[],
  fallbackAccount: string,
  labelsByAccount: { accountId: string; labels: MailLabel[] }[],
  labelName: string,
  viewLabelId: string | null,
) {
  return targets.flatMap((m) => {
    const owner = m.accountId ?? fallbackAccount;
    const userLabels = labelsByAccount
      .find((a) => a.accountId === owner)
      ?.labels.filter((l) => l.type === "user");
    const target = userLabels?.find((l) => l.name === labelName);
    if (!userLabels || !target) return [];
    const outlook = target.id.startsWith("folder:") || target.id.startsWith("category:");
    const userIds = new Set(
      userLabels
        .filter((l) => !outlook || isMoveSourceLabel(l.id, target.id, true))
        .map((l) => l.id),
    );
    const remove = rowLabels(m).filter((id) => userIds.has(id) && id !== target.id);
    const leavesView = viewLabelId != null && isMoveSourceLabel(viewLabelId, target.id, outlook);
    if (leavesView && !remove.includes(viewLabelId)) remove.push(viewLabelId);
    return [{ m, owner, targetId: target.id, remove, leavesView }];
  });
}

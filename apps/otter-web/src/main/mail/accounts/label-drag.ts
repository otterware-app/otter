import { actedFrom } from "@otter/client/mail/archive";
import type { MailLabel } from "@otter/client/mail/types";
import { isMoveSourceLabel, isThreadDrag, readThreadDrag } from "../thread-drag";
import type { MailCapabilities } from "@otter/contracts";
import type { ModifyThreadParams } from "@otter/client/mail/api";
import { isAssignableLabel } from "@otter/client/mail/label-tree";

const LABEL_DRAG_MIME = "application/x-gmail-label";

type LabelDragPayload = { mailboxId: string; id: string; name: string };

export function canNest(label: MailLabel) {
  return isAssignableLabel(label) && !label.id.startsWith("category:");
}

export function startLabelDrag(data: DataTransfer, mailboxId: string, label: MailLabel) {
  const { id, name } = label;
  data.setData(LABEL_DRAG_MIME, JSON.stringify({ mailboxId, id, name } satisfies LabelDragPayload));
  data.effectAllowed = "move";
}

function readLabel(data: DataTransfer): LabelDragPayload | null {
  try {
    const input = JSON.parse(data.getData(LABEL_DRAG_MIME));
    if (
      typeof input?.mailboxId === "string" &&
      typeof input.id === "string" &&
      typeof input.name === "string"
    ) {
      return { mailboxId: input.mailboxId, id: input.id, name: input.name };
    }
  } catch {}
  return null;
}

export function labelMove(
  data: DataTransfer,
  mailboxId: string,
  labels: MailLabel[],
  target: MailLabel | null,
) {
  const drag = readLabel(data);
  if (!drag || (target && !canNest(target))) return null;
  if (drag.mailboxId !== mailboxId) return { error: "That label belongs to another mailbox" };
  const source = labels.find((label) => label.id === drag.id);
  if (!source || !canNest(source) || source.name !== drag.name) return null;
  if (
    target &&
    (target.id === source.id ||
      target.name === source.name ||
      target.name.startsWith(source.name + "/"))
  ) {
    return { error: "Can't nest a label inside itself" };
  }
  const segment = source.name.split("/").pop();
  if (!segment) return null;
  const name = target ? `${target.name}/${segment}` : segment;
  return name === source.name ? null : { source, name };
}

function copyThreads(label: MailLabel, capabilities: MailCapabilities, altKey: boolean) {
  return (
    label.id.startsWith("category:") ||
    (altKey && capabilities.multipleLabels && !label.id.startsWith("folder:"))
  );
}

export function dropEffect(
  data: DataTransfer,
  target: MailLabel | null,
  capabilities: MailCapabilities,
  altKey: boolean,
) {
  if (target && !isAssignableLabel(target)) return null;
  if (isThreadDrag(data)) {
    if (!target) return null;
    return copyThreads(target, capabilities, altKey) ? "copy" : "move";
  }
  return (!target || canNest(target)) && data.types.includes(LABEL_DRAG_MIME) ? "move" : null;
}

export function threadChanges(
  data: DataTransfer,
  accountId: string,
  label: MailLabel,
  capabilities: MailCapabilities,
  altKey: boolean,
): ModifyThreadParams[] | null {
  const payload = readThreadDrag(data);
  if (!payload || !Array.isArray(payload.threads) || !isAssignableLabel(label)) return null;
  const { threads, fromLabelId } = payload;
  if (fromLabelId !== null && (typeof fromLabelId !== "string" || !fromLabelId)) return null;
  if (fromLabelId === label.id || !threads.length) return null;

  // Search results can include other accounts. Each mailbox owns its own labels.
  const ids = new Set<string>();
  for (const thread of threads) {
    if (
      typeof thread?.accountId !== "string" ||
      typeof thread.threadId !== "string" ||
      !thread.threadId
    )
      return null;
    if (thread.accountId === accountId) ids.add(thread.threadId);
  }
  const remove =
    fromLabelId &&
    !copyThreads(label, capabilities, altKey) &&
    isMoveSourceLabel(fromLabelId, label.id, capabilities.foldersAndCategories);
  const from = actedFrom(fromLabelId ? [fromLabelId] : []);
  return [...ids].map((threadId) => ({
    accountId,
    threadId,
    addLabelIds: [label.id],
    removeLabelIds: remove && fromLabelId ? [fromLabelId] : undefined,
    from,
  }));
}

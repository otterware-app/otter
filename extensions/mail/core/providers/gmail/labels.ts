import type { MailLabel } from "@otter/contracts/mail-model";
import { logger } from "@otter/runtime/logger";
import { mapPool } from "@otter/runtime/pool";
import { mailboxSession } from "@otter/runtime/connections/session";
import { GmailApiError } from "./errors.ts";
import { gmailFetch } from "./request.ts";

type Label = { id: string; name: string; type: string };
type LabelDetail = {
  messagesUnread?: number;
  messagesTotal?: number;
  color?: { backgroundColor?: string; textColor?: string };
};

export async function listLabelNames(accountId: string, source?: "sync"): Promise<Label[]> {
  const { labels } = await gmailFetch<{ labels?: Label[] }>(accountId, "/labels", {
    background: source === "sync",
  });
  return labels ?? [];
}

async function labelDetail(accountId: string, id: string) {
  try {
    return await gmailFetch<LabelDetail>(accountId, `/labels/${id}`);
  } catch (error) {
    // Gmail can refuse detail for an otherwise valid label, or it can disappear after listing.
    if (!(error instanceof GmailApiError && (error.status === 400 || error.status === 404)))
      throw error;
    logger.info("gmail", `label detail unavailable (${error.status}): ${error.message}`);
  }
}

export async function listLabels(accountId: string, source?: "sync"): Promise<MailLabel[]> {
  const owner = mailboxSession(accountId);
  const labels = await listLabelNames(accountId, source);
  const result = await mapPool(labels, 8, async (label): Promise<MailLabel> => {
    owner.assertActive();
    const detail = await labelDetail(accountId, label.id);
    const color = detail?.color;
    return {
      id: label.id,
      name: label.name,
      type: label.type === "system" ? "system" : "user",
      unread: detail?.messagesUnread,
      total: detail?.messagesTotal,
      color:
        color?.backgroundColor && color.textColor
          ? { backgroundColor: color.backgroundColor, textColor: color.textColor }
          : undefined,
    };
  });
  owner.assertActive();
  return result;
}

export async function createLabel(accountId: string, name: string): Promise<MailLabel> {
  const data = await gmailFetch<Label>(accountId, "/labels", {
    method: "POST",
    body: { name, labelListVisibility: "labelShow", messageListVisibility: "show" },
  });
  return { id: data.id, name: data.name, type: "user" };
}

export async function updateLabel(
  accountId: string,
  { labelId, name, color }: { labelId: string; name?: string; color?: MailLabel["color"] },
) {
  const owner = mailboxSession(accountId);
  const labels = name ? await listLabelNames(accountId) : [];
  const previous = labels.find((label) => label.id === labelId)?.name;
  owner.assertActive();
  await gmailFetch(accountId, `/labels/${labelId}`, {
    method: "PATCH",
    body: { name: name || undefined, color },
  });
  // Gmail nests by path. Renaming a label does not move its children.
  if (!name || !previous || name === previous) return;
  for (const child of labels) {
    if (child.type !== "user" || !child.name.startsWith(previous + "/")) continue;
    owner.assertActive();
    await gmailFetch(accountId, `/labels/${child.id}`, {
      method: "PATCH",
      body: { name: name + child.name.slice(previous.length) },
    });
  }
}

export async function deleteLabel(accountId: string, labelId: string) {
  await gmailFetch(accountId, `/labels/${labelId}`, { method: "DELETE" });
}

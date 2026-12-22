import * as Effect from "effect/Effect";
import type { MailLabel } from "@otter/contracts/mail-model";
import { evaluate } from "@otter/runtime/effects";
import { logger } from "@otter/runtime/logger";
import { mailboxSession } from "@otter/runtime/connections/session";
import * as answers from "./answers.ts";
import { GmailApiError } from "./errors.ts";
import { askGmail, tellGmail } from "./request.ts";

export const listLabelNames = (accountId: string, source?: "sync") =>
  askGmail(answers.labels, accountId, "/labels", { background: source === "sync" }).pipe(
    Effect.map(({ labels = [] }) => labels),
  );

/** Gmail can refuse detail for an otherwise valid label, or it can disappear after listing. */
const labelDetail = (accountId: string, id: string) =>
  askGmail(answers.labelDetail, accountId, `/labels/${id}`).pipe(
    Effect.catch((error) => {
      if (!(error instanceof GmailApiError && (error.status === 400 || error.status === 404)))
        return Effect.fail(error);
      logger.info("gmail", `label detail unavailable (${error.status}): ${error.message}`);
      return Effect.succeed(undefined);
    }),
  );

export const listLabels = Effect.fnUntraced(function* (accountId: string, source?: "sync") {
  const assertActive = evaluate(mailboxSession(accountId).assertActive);
  const labels = yield* listLabelNames(accountId, source);
  const result = yield* Effect.forEach(
    labels,
    Effect.fnUntraced(function* (label) {
      yield* assertActive;
      const detail = yield* labelDetail(accountId, label.id);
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
      } satisfies MailLabel as MailLabel;
    }),
    { concurrency: 8 },
  );
  yield* assertActive;
  return result;
});

export const createLabel = (accountId: string, name: string) =>
  askGmail(answers.label, accountId, "/labels", {
    method: "POST",
    body: { name, labelListVisibility: "labelShow", messageListVisibility: "show" },
  }).pipe(Effect.map(({ id, name }): MailLabel => ({ id, name, type: "user" })));

export const updateLabel = Effect.fnUntraced(function* (
  accountId: string,
  { labelId, name, color }: { labelId: string; name?: string; color?: MailLabel["color"] },
) {
  const assertActive = evaluate(mailboxSession(accountId).assertActive);
  const labels = name ? yield* listLabelNames(accountId) : [];
  const previous = labels.find((label) => label.id === labelId)?.name;
  yield* assertActive;
  yield* tellGmail(accountId, `/labels/${labelId}`, {
    method: "PATCH",
    body: { name: name || undefined, color },
  });
  // Gmail nests by path. Renaming a label does not move its children.
  if (!name || !previous || name === previous) return;
  for (const child of labels) {
    if (child.type !== "user" || !child.name.startsWith(previous + "/")) continue;
    yield* assertActive;
    yield* tellGmail(accountId, `/labels/${child.id}`, {
      method: "PATCH",
      body: { name: name + child.name.slice(previous.length) },
    });
  }
});

export const deleteLabel = (accountId: string, labelId: string) =>
  tellGmail(accountId, `/labels/${labelId}`, { method: "DELETE" });

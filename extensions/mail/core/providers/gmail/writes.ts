import * as Effect from "effect/Effect";
import { evaluate } from "@otter/runtime/effects";
import { mailboxSession } from "@otter/runtime/connections/session";
import type { LabelChange } from "../provider.ts";
import * as answers from "./answers.ts";
import { listAllIds } from "./listing.ts";
import { fetchMetadataForIds } from "./messages.ts";
import { askGmail, tellGmail } from "./request.ts";

const modify = (accountId: string, path: string, change: LabelChange) =>
  tellGmail(accountId, path + "/modify", {
    method: "POST",
    body: { addLabelIds: change.addLabelIds ?? [], removeLabelIds: change.removeLabelIds ?? [] },
  });

export const modifyMessage = (accountId: string, messageId: string, change: LabelChange) =>
  modify(accountId, `/messages/${messageId}`, change);

export const modifyThread = (accountId: string, threadId: string, change: LabelChange) =>
  modify(accountId, `/threads/${threadId}`, change);

export const trashMessage = (accountId: string, messageId: string) =>
  tellGmail(accountId, `/messages/${messageId}/trash`, { method: "POST" });

export const trashThread = (accountId: string, threadId: string) =>
  tellGmail(accountId, `/threads/${threadId}/trash`, { method: "POST" });

export const untrashThread = Effect.fnUntraced(function* (accountId: string, threadId: string) {
  const owner = mailboxSession(accountId);
  const { messages = [] } = yield* askGmail(
    answers.readFound,
    accountId,
    `/threads/${threadId}/untrash`,
    { method: "POST" },
  );
  yield* evaluate(owner.assertActive);
  return yield* fetchMetadataForIds(
    accountId,
    messages.map((m) => m.id),
  );
});

export const untrashMessage = Effect.fnUntraced(function* (accountId: string, messageId: string) {
  const owner = mailboxSession(accountId);
  yield* tellGmail(accountId, `/messages/${messageId}/untrash`, { method: "POST" });
  yield* evaluate(owner.assertActive);
  return yield* fetchMetadataForIds(accountId, [messageId]);
});

const batch = Effect.fnUntraced(function* (
  accountId: string,
  ids: string[],
  action: "batchModify" | "batchDelete",
) {
  const owner = mailboxSession(accountId);
  for (let i = 0; i < ids.length; i += 1000) {
    yield* evaluate(owner.assertActive);
    yield* tellGmail(accountId, `/messages/${action}`, {
      method: "POST",
      body: {
        ids: ids.slice(i, i + 1000),
        removeLabelIds: action === "batchModify" ? ["UNREAD"] : undefined,
      },
    });
  }
});

export const batchMarkRead = (accountId: string, messageIds: string[]) =>
  batch(accountId, messageIds, "batchModify");

export const batchDeleteMessages = (accountId: string, messageIds: string[]) =>
  batch(accountId, messageIds, "batchDelete");

export const emptyFolder = Effect.fnUntraced(function* (
  accountId: string,
  labelId: "SPAM" | "TRASH",
) {
  const owner = mailboxSession(accountId);
  // Cached mail may have been restored elsewhere. Delete only after a complete listing.
  const ids = yield* listAllIds(accountId, labelId);
  yield* evaluate(owner.assertActive);
  yield* batchDeleteMessages(accountId, ids);
  return ids;
});

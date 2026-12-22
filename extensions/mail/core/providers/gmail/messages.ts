import * as Effect from "effect/Effect";
import type { MessageDetail, MessageSummary } from "@otter/contracts/mail-model";
import { fromBase64 } from "@otter/shared/bytes";
import { evaluate } from "@otter/runtime/effects";
import { mailboxSession } from "@otter/runtime/connections/session";
import type { Opened } from "../provider.ts";
import * as answers from "./answers.ts";
import { detailOf, headerValue, mapMessageSummary } from "./decode.ts";
import type { GmailApiError } from "./errors.ts";
import { askGmail } from "./request.ts";

const SUMMARY_HEADERS = ["From", "To", "Cc", "Subject", "Date", "Message-ID", "References"];

function metadata(accountId: string, messageId: string, headers: string[]) {
  const query = new URLSearchParams({ format: "metadata" });
  for (const name of headers) query.append("metadataHeaders", name);
  return askGmail(answers.readMessage, accountId, `/messages/${messageId}?${query}`);
}

/** A purge between history and fetch must not keep the sync cursor stuck. */
const ifPresent = <A>(
  read: Effect.Effect<A, Error | GmailApiError>,
): Effect.Effect<A | null, Error> =>
  Effect.catchTag(read, "GmailApiError", (error) =>
    error.reason._tag === "ProviderNotFound" ? Effect.succeed(null) : Effect.fail(error),
  );

export const getUnsubscribeHeaders = (accountId: string, messageId: string) =>
  ifPresent(metadata(accountId, messageId, ["List-Unsubscribe", "List-Unsubscribe-Post"])).pipe(
    Effect.map((msg) => ({
      listUnsubscribe: msg ? headerValue(msg, "List-Unsubscribe") : "",
      oneClick:
        !!msg && /List-Unsubscribe=One-Click/i.test(headerValue(msg, "List-Unsubscribe-Post")),
    })),
  );

export const fetchReplyHeaders = (accountId: string, messageId: string) =>
  metadata(accountId, messageId, ["Message-ID", "References"]).pipe(
    Effect.map((msg) => ({
      messageIdHeader: headerValue(msg, "Message-ID") || null,
      referencesHeader: headerValue(msg, "References") || null,
    })),
  );

export const getMessage = (accountId: string, messageId: string, opened?: Opened) =>
  askGmail(answers.readMessage, accountId, `/messages/${messageId}?format=full`, { opened }).pipe(
    Effect.map(detailOf),
  );

export const getThread = (accountId: string, threadId: string) =>
  askGmail(answers.readThread, accountId, `/threads/${threadId}?format=full`).pipe(
    Effect.map(({ messages = [] }) => messages.map(detailOf)),
  );

const fetchBatch = Effect.fnUntraced(function* <T extends MessageSummary>(
  accountId: string,
  ids: string[],
  read: (id: string) => Effect.Effect<T, Error>,
): Effect.fn.Return<T[], Error> {
  const assertActive = evaluate(mailboxSession(accountId).assertActive);
  const rows = yield* Effect.forEach(
    ids,
    (id) => Effect.andThen(assertActive, ifPresent(read(id))),
    { concurrency: 6 },
  );
  yield* assertActive;
  return rows.filter((row) => row !== null);
});

export const fetchMetadataForIds = (
  accountId: string,
  ids: string[],
): Effect.Effect<MessageSummary[], Error> =>
  fetchBatch(accountId, ids, (id) =>
    Effect.map(metadata(accountId, id, SUMMARY_HEADERS), mapMessageSummary),
  );

export const fetchMessagesForIds = (
  accountId: string,
  ids: string[],
): Effect.Effect<MessageDetail[], Error> =>
  fetchBatch(accountId, ids, (id) => getMessage(accountId, id));

export const fetchAttachment = Effect.fnUntraced(function* (
  accountId: string,
  messageId: string,
  attachmentId: string,
) {
  const path = `/messages/${messageId}/attachments/${attachmentId}`;
  const { data } = yield* askGmail(answers.readAttachment, accountId, path);
  if (data === undefined)
    return yield* Effect.fail(new Error(`Attachment ${attachmentId} returned no data.`));
  return yield* evaluate(() => fromBase64(data));
});

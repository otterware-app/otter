import { parseMessage } from "../../protocols/mime.ts";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { evaluate } from "@otter/runtime/effects";
import { backendCache } from "@otter/runtime/cache";
import { type FetchQuery } from "../../protocols/index.ts";
import type { MessageSummary } from "@otter/contracts/mail-model";
import type { Opened, ReplyHeaders, UnsubscribeHeaders } from "../provider.ts";
import { selectFolder, useImapClient } from "./connection.ts";
import { byFolder, foldersOf, parseMessageId, type MessageRef } from "./folders.ts";
import { DETAIL_QUERY, SUMMARY_QUERY, toDetail, toSummary } from "./messages.ts";

export class MessageGone extends Data.TaggedError("MessageGone")<{ id: string }> {
  override get message() {
    return `Message ${this.id} is no longer on the server.`;
  }
}

const movedTo = backendCache(() => new Map<string, Map<string, string>>());

export function rememberMove(accountId: string, fromId: string, toId: string): void {
  let moves = movedTo().get(accountId);
  if (fromId === toId) {
    moves?.delete(fromId);
    return;
  }
  if (!moves) movedTo().set(accountId, (moves = new Map()));
  moves.delete(toId);
  moves.set(fromId, toId);
}

export function currentId(accountId: string, id: string): string {
  const moves = movedTo().get(accountId);
  if (!moves) return id;
  let current = id;
  const seen = new Set<string>([current]);
  for (let hops = 0; moves.has(current) && hops < 10; hops++) {
    const next = moves.get(current)!;
    if (seen.has(next)) break;
    seen.add(next);
    current = next;
  }
  return current;
}

export function forgetMoves(accountId: string): void {
  movedTo().delete(accountId);
}

const fetchOne = (accountId: string, id: string, query: FetchQuery, opened?: Opened) =>
  useImapClient(
    accountId,
    (client) =>
      Effect.gen(function* () {
        const gone = new MessageGone({ id });
        const ref = yield* evaluate(() => parseMessageId(currentId(accountId, id)));
        const mailbox = yield* selectFolder(client, ref.path).pipe(
          Effect.catchTag("FolderGone", () => Effect.fail(gone)),
        );
        const folder = (yield* foldersOf(accountId, client)).get(ref.path);
        if (mailbox.uidValidity !== ref.uidValidity || !folder) return yield* Effect.fail(gone);
        const [message] = yield* client.fetch([ref.uid], query);
        if (!message) return yield* Effect.fail(gone);
        opened?.mark("answered");
        return { folder, message, uidValidity: mailbox.uidValidity };
      }),
    { opened },
  );

const summariesIn = (accountId: string, path: string, refs: MessageRef[]) =>
  useImapClient(accountId, (client) =>
    Effect.gen(function* () {
      const mailbox = yield* selectFolder(client, path);
      const folder = (yield* foldersOf(accountId, client)).get(path);
      const uids = refs.filter((r) => r.uidValidity === mailbox.uidValidity).map((r) => r.uid);
      if (!folder || uids.length === 0) return [];
      const fetched = yield* client.fetch(uids, SUMMARY_QUERY);
      return yield* Effect.forEach(fetched, (message) =>
        toSummary(folder, mailbox.uidValidity, message),
      );
    }).pipe(Effect.catchTag("FolderGone", () => Effect.succeed<MessageSummary[]>([]))),
  );

export const getSummaries = Effect.fnUntraced(function* (accountId: string, ids: string[]) {
  const summaries: MessageSummary[] = [];
  const folders = yield* evaluate(() => byFolder(ids.map((id) => currentId(accountId, id))));
  for (const [path, refs] of folders)
    summaries.push(...(yield* summariesIn(accountId, path, refs)));
  return summaries;
});

export const getMessage = (accountId: string, id: string, opened?: Opened) =>
  fetchOne(accountId, id, DETAIL_QUERY, opened).pipe(
    Effect.flatMap(({ folder, message, uidValidity }) => toDetail(folder, uidValidity, message)),
  );

export const fetchAttachment = Effect.fnUntraced(function* (
  accountId: string,
  id: string,
  attachmentId: string,
) {
  const { message } = yield* fetchOne(accountId, id, { source: true });
  const parsed = yield* parseMessage(message.source ?? new Uint8Array());
  const attachment = parsed.attachments[Number(attachmentId)];
  if (!attachment)
    return yield* Effect.fail(new MessageGone({ id: `${id} attachment ${attachmentId}` }));
  return attachment.bytes;
});

export const getReplyHeaders = (accountId: string, id: string) =>
  fetchOne(accountId, id, { envelope: true, headers: ["References"] }).pipe(
    Effect.map(({ message }): ReplyHeaders => ({
      messageIdHeader: message.envelope?.messageId ?? null,
      referencesHeader: message.headers?.references || null,
    })),
  );

export const getUnsubscribeHeaders = (accountId: string, id: string) =>
  fetchOne(accountId, id, { headers: ["List-Unsubscribe", "List-Unsubscribe-Post"] }).pipe(
    Effect.map(({ message }): UnsubscribeHeaders => ({
      listUnsubscribe: message.headers?.["list-unsubscribe"] ?? "",
      oneClick: /one-click/i.test(message.headers?.["list-unsubscribe-post"] ?? ""),
    })),
  );

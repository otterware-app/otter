import { backendCache } from "../../../runtime/cache.ts";
import { parseMessage, type FetchQuery, type FetchedMessage } from "../../protocols/index.ts";
import type { MessageDetail, MessageSummary } from "@otter/contracts/mail-model";
import type { Opened } from "../provider.ts";
import { FolderGone, inFolder, selectFolder, withImap } from "./connection.ts";
import { byFolder, foldersOf, parseMessageId, type Folder } from "./folders.ts";
import { DETAIL_QUERY, SUMMARY_QUERY, toDetail, toSummary } from "./messages.ts";

export class MessageGone extends Error {
  constructor(id: string) {
    super(`Message ${id} is no longer on the server.`);
    this.name = "MessageGone";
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

async function fetchOne(
  accountId: string,
  id: string,
  query: FetchQuery,
  opened?: Opened,
): Promise<{ folder: Folder; message: FetchedMessage; uidValidity: number }> {
  try {
    return await withImap(
      accountId,
      async (client) => {
        const ref = parseMessageId(currentId(accountId, id));
        const mailbox = await selectFolder(client, ref.path);
        const folder = (await foldersOf(accountId, client)).get(ref.path);
        if (mailbox.uidValidity !== ref.uidValidity || !folder) throw new MessageGone(id);
        const [message] = await client.fetch([ref.uid], query);
        if (!message) throw new MessageGone(id);
        opened?.mark("answered");
        return { folder, message, uidValidity: mailbox.uidValidity };
      },
      { opened },
    );
  } catch (err) {
    throw err instanceof FolderGone ? new MessageGone(id) : err;
  }
}

export async function getSummaries(accountId: string, ids: string[]): Promise<MessageSummary[]> {
  const summaries: MessageSummary[] = [];
  for (const [path, refs] of byFolder(ids.map((id) => currentId(accountId, id)))) {
    await inFolder(accountId, path, async (client, mailbox) => {
      const folder = (await foldersOf(accountId, client)).get(path);
      const uids = refs.filter((r) => r.uidValidity === mailbox.uidValidity).map((r) => r.uid);
      if (!folder || uids.length === 0) return;
      for (const message of await client.fetch(uids, SUMMARY_QUERY)) {
        summaries.push(await toSummary(folder, mailbox.uidValidity, message));
      }
    }).catch((err: unknown) => {
      if (!(err instanceof FolderGone)) throw err;
    });
  }
  return summaries;
}

export async function getMessage(
  accountId: string,
  id: string,
  opened?: Opened,
): Promise<MessageDetail> {
  const { folder, message, uidValidity } = await fetchOne(accountId, id, DETAIL_QUERY, opened);
  return toDetail(folder, uidValidity, message);
}

export async function fetchAttachment(
  accountId: string,
  id: string,
  attachmentId: string,
): Promise<Uint8Array> {
  const { message } = await fetchOne(accountId, id, { source: true });
  const parsed = await parseMessage(message.source ?? new Uint8Array());
  const attachment = parsed.attachments[Number(attachmentId)];
  if (!attachment) throw new MessageGone(`${id} attachment ${attachmentId}`);
  return attachment.bytes;
}

export async function getReplyHeaders(
  accountId: string,
  id: string,
): Promise<{ messageIdHeader: string | null; referencesHeader: string | null }> {
  const { message } = await fetchOne(accountId, id, { envelope: true, headers: ["References"] });
  return {
    messageIdHeader: message.envelope?.messageId ?? null,
    referencesHeader: message.headers?.references || null,
  };
}

export async function getUnsubscribeHeaders(
  accountId: string,
  id: string,
): Promise<{ listUnsubscribe: string; oneClick: boolean }> {
  const { message } = await fetchOne(accountId, id, {
    headers: ["List-Unsubscribe", "List-Unsubscribe-Post"],
  });
  return {
    listUnsubscribe: message.headers?.["list-unsubscribe"] ?? "",
    oneClick: /one-click/i.test(message.headers?.["list-unsubscribe-post"] ?? ""),
  };
}

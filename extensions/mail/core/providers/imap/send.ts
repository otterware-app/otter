import * as Effect from "effect/Effect";
import { utf8Encode } from "@otter/shared/bytes";
import { attempt } from "@otter/runtime/effects";
import { logger } from "@otter/runtime/logger";
import { sendMail, SmtpError, type ImapClient } from "../../protocols/index.ts";
import { parseHeaders } from "../../protocols/imap/structures.ts";
import { getAccount } from "@otter/runtime/connections/account-store";
import { mailboxSession, type MailboxSession } from "@otter/runtime/connections/session";
import * as store from "../../storage/mail-store.ts";
import {
  buildMime,
  newMessageIdHeader,
  senderOf,
  splitAddressList,
  type OutgoingMessage,
} from "../../outgoing.ts";
import {
  DraftChanged,
  SendUncertain,
  type DraftSave,
  type OutgoingMail,
  type SubmissionContext,
} from "../provider.ts";
import {
  accessFor,
  findByMessageId,
  isMessageIdHeader,
  noteSignInFailure,
  selectFolder,
  smtpOptions,
  tagFailure,
  withImap,
  type ImapAccess,
} from "./connection.ts";
import { ensureFolder, foldersOf, messageId, parseMessageId } from "./folders.ts";
import { referencesFor, threadIdOf } from "./messages.ts";
import { expungeOnly } from "./writes.ts";

/** Date and Message-ID up front: the Gmail API adds them, SMTP servers may not. */
const withIds = (mime: string, messageIdHeader: string, date: Date) =>
  `Date: ${date.toUTCString()}\r\nMessage-ID: ${messageIdHeader}\r\n${mime}`;

function addressesIn(...lists: (string | undefined)[]): string[] {
  return lists
    .flatMap((list) => (list ? splitAddressList(list) : []))
    .map((entry) => (/<([^>]+)>\s*$/.exec(entry)?.[1] ?? entry).trim())
    .filter((address) => address.includes("@"));
}

/** When to look for the server's own copy in Sent before filing one. */
const FILED_CHECKS_MS = [1000, 3000];

async function sender(accountId: string, from?: string, draft = false) {
  const account = await getAccount(accountId);
  if (!account) throw new Error(`Account not found: ${accountId}`);
  return senderOf(account, from, { draft });
}

async function submit(
  owner: MailboxSession,
  access: ImapAccess,
  from: string,
  to: string[],
  raw: string,
  header: string,
) {
  const { accountId } = owner;
  owner.assertActive();
  if (to.length === 0) throw new Error("Add at least one recipient.");
  try {
    await sendMail(smtpOptions(access), { from, to }, raw);
  } catch (err) {
    if (owner.current()) noteSignInFailure(accountId, access, err);
    if (err instanceof SmtpError && err.uncertain) {
      if (owner.current() && (await inSent(accountId, header).catch(() => false))) return;
      throw new SendUncertain({ cause: err });
    }
    throw tagFailure(err, access.settings.smtp.host, access.settings.username);
  }
}

async function inSent(accountId: string, header: string): Promise<boolean> {
  return withImap(
    accountId,
    async (client) => {
      const sent = (await foldersOf(accountId, client)).withRole("SENT");
      if (!sent) return false;
      await selectFolder(client, sent.path);
      return (await findByMessageId(client, header)).length > 0;
    },
    { retry: false },
  );
}

/** Files what was just sent in Sent, unless the server already has. In the background: the mail went. */
function fileSent(owner: MailboxSession, raw: string, header: string): void {
  if (!owner.current()) return;
  const { accountId } = owner;
  const file = Effect.gen(function* () {
    for (const delay of FILED_CHECKS_MS) {
      yield* Effect.sleep(delay);
      if (!owner.current() || (yield* attempt(() => inSent(accountId, header)))) return;
    }
    yield* attempt(() =>
      withImap(
        accountId,
        async (client) => {
          owner.assertActive();
          const sent = await ensureFolder(accountId, client, "SENT", "Sent");
          owner.assertActive();
          await client.append(sent.path, raw, { flags: ["\\Seen"] });
        },
        { retry: false },
      ),
    );
  }).pipe(
    Effect.catch((err) =>
      Effect.sync(() => {
        if (owner.current())
          logger.warn("imap", "Sent, but could not file it in Sent: " + err.message);
      }),
    ),
  );
  Effect.runFork(Effect.forkIn(file, owner.scope, { startImmediately: true }));
}

export async function send(accountId: string, mail: OutgoingMail): Promise<{ messageId?: string }> {
  const owner = mailboxSession(accountId);
  const access = await accessFor(accountId);
  owner.assertActive();
  const { email, from } = await sender(accountId, mail.from);
  const header = newMessageIdHeader(email);
  const date = new Date();
  const message: OutgoingMessage = {
    from,
    to: mail.to,
    cc: mail.cc,
    subject: mail.subject,
    body: mail.body,
    bodyHtml: mail.bodyHtml,
    inReplyTo: mail.inReplyTo,
    references: mail.references,
    attachments: mail.attachments,
  };
  await submit(
    owner,
    access,
    email,
    addressesIn(mail.to, mail.cc, mail.bcc),
    withIds(buildMime(message), header, date),
    header,
  );
  fileSent(owner, withIds(buildMime({ ...message, bcc: mail.bcc }), header, date), header);
  return {};
}

export async function sendDraft(
  accountId: string,
  draftId: string,
  mail: OutgoingMail,
  context?: SubmissionContext,
): Promise<{ messageId?: string }> {
  const owner = mailboxSession(accountId);
  const sent = await send(accountId, mail);
  if (!owner.current()) return sent;
  try {
    const { messageId } = await deleteDraft(accountId, draftId, context?.expectRevision);
    if (owner.current() && messageId) store.deleteMessage(accountId, messageId);
  } catch (err) {
    if (owner.current() && !(err instanceof DraftChanged))
      logger.warn("imap", `Sent, but couldn't delete its draft: ${String(err)}`);
  }
  return sent;
}

/** A header block without its Bcc (folded lines too): Bcc goes in the envelope only. */
function withoutBcc(head: string): string {
  const kept: string[] = [];
  let dropping = false;
  for (const line of head.split(/\r?\n/)) {
    if (!/^[ \t]/.test(line)) dropping = /^bcc\s*:/i.test(line);
    if (!dropping) kept.push(line);
  }
  return kept.join("\r\n");
}

export async function sendRaw(accountId: string, raw: string): Promise<void> {
  const owner = mailboxSession(accountId);
  const access = await accessFor(accountId);
  owner.assertActive();
  const { email } = await sender(accountId);
  const split = /\r?\n\r?\n/.exec(raw);
  const head = split ? raw.slice(0, split.index) : raw;
  const headers = parseHeaders(utf8Encode(head));
  const hidden = withoutBcc(head) + raw.slice(head.length);
  const header = headers["message-id"]?.trim() || newMessageIdHeader(email);
  const complete = headers["message-id"] ? hidden : withIds(hidden, header, new Date());
  await submit(
    owner,
    access,
    email,
    addressesIn(headers.to, headers.cc, headers.bcc),
    complete,
    header,
  );
  fileSent(owner, complete, header);
}

/**
 * A draft's versions in Drafts: those SEARCH finds, and the ones the cache
 * knows, checked by UID, since some servers' search lags behind an APPEND.
 */
async function versionUids(
  accountId: string,
  client: ImapClient,
  draftId: string,
  path: string,
  uidValidity: number,
): Promise<number[]> {
  const cached = store
    .getMessageIdsByHeader(accountId, draftId)
    .map(parseMessageId)
    .filter((ref) => ref.path === path && ref.uidValidity === uidValidity)
    .map((ref) => ref.uid);
  const known =
    cached.length === 0
      ? []
      : (await client.fetch(cached, { envelope: true, flags: true }))
          .filter(
            (m) => m.envelope?.messageId?.trim() === draftId && !m.flags?.includes("\\Deleted"),
          )
          .map((m) => m.uid);
  const found = await findByMessageId(client, draftId);
  return [...new Set([...found, ...known])].sort((a, b) => a - b);
}

async function draftVersions(accountId: string, draftId: string) {
  return withImap(accountId, async (client) => {
    const drafts = (await foldersOf(accountId, client)).withRole("DRAFT");
    if (!drafts) return null;
    const mailbox = await selectFolder(client, drafts.path);
    const uids = await versionUids(accountId, client, draftId, drafts.path, mailbox.uidValidity);
    return { path: drafts.path, uidValidity: mailbox.uidValidity, uids };
  });
}

export async function saveDraft(
  accountId: string,
  draft: DraftSave,
): Promise<{ draftId: string; messageId?: string; threadId?: string }> {
  const owner = mailboxSession(accountId);
  const { email, from } = await sender(accountId, draft.from, true);
  owner.assertActive();
  const draftId = isMessageIdHeader(draft.draftId) ? draft.draftId : newMessageIdHeader(email);
  const root = referencesFor(draft.threadId);
  const references = root === draftId ? undefined : root;
  const raw = withIds(
    buildMime({
      from,
      to: draft.to,
      cc: draft.cc,
      bcc: draft.bcc,
      subject: draft.subject,
      body: draft.body,
      bodyHtml: draft.bodyHtml,
      attachments: draft.attachments,
      references,
    }),
    draftId,
    new Date(),
  );
  const saved = await withImap(
    accountId,
    async (client) => {
      owner.assertActive();
      const drafts = await ensureFolder(accountId, client, "DRAFT", "Drafts");
      owner.assertActive();
      const appended = await client.append(drafts.path, raw, { flags: ["\\Draft", "\\Seen"] });
      const mailbox = await selectFolder(client, drafts.path);
      owner.assertActive();
      if (appended && appended.uidValidity !== mailbox.uidValidity) throw new DraftChanged();
      const versions = await versionUids(
        accountId,
        client,
        draftId,
        drafts.path,
        mailbox.uidValidity,
      );
      const latest = versions.at(-1);
      if (appended && latest !== undefined && latest > appended.uid) throw new DraftChanged();
      const uid = appended?.uid ?? latest;
      const older = uid === undefined ? [] : versions.filter((version) => version < uid);
      if (older.length > 0) {
        owner.assertActive();
        await client.store(older, { add: ["\\Deleted"] });
        await expungeOnly(client, older);
      }
      return { path: drafts.path, uidValidity: mailbox.uidValidity, uid, older };
    },
    { retry: false },
  );
  owner.assertActive();
  for (const uid of saved.older) {
    store.deleteMessage(accountId, messageId(saved.uidValidity, uid, saved.path));
  }
  return {
    draftId,
    messageId: saved.uid ? messageId(saved.uidValidity, saved.uid, saved.path) : undefined,
    threadId: threadIdOf(references, null, draftId, draft.subject) ?? undefined,
  };
}

export async function deleteDraft(
  accountId: string,
  draftId: string,
  expectRevision?: string,
): Promise<{ messageId?: string }> {
  const owner = mailboxSession(accountId);
  const found = await draftVersions(accountId, draftId);
  owner.assertActive();
  if (!found || found.uids.length === 0) return {};
  const ids = found.uids.map((uid) => messageId(found.uidValidity, uid, found.path));
  if (expectRevision && ids.at(-1) !== expectRevision) throw new DraftChanged();
  await withImap(accountId, async (client) => {
    await selectFolder(client, found.path, found.uidValidity);
    owner.assertActive();
    await client.store(found.uids, { add: ["\\Deleted"] });
    await expungeOnly(client, found.uids);
  });
  owner.assertActive();
  for (const id of ids.slice(0, -1)) store.deleteMessage(accountId, id);
  return { messageId: ids.at(-1) };
}

export async function getDraftVersion(accountId: string, draftId: string): Promise<string | null> {
  const found = await draftVersions(accountId, draftId);
  const uid = found?.uids.at(-1);
  return found && uid !== undefined ? messageId(found.uidValidity, uid, found.path) : null;
}

export async function findDraftId(
  accountId: string,
  id: string,
  threadId?: string,
): Promise<string | null> {
  const isDraft = (m: string) => store.getMessageLabelIds(accountId, m)?.includes("DRAFT");
  const header = (m: string) => store.getStoredReplyHeaders(accountId, m).messageIdHeader;
  if (isDraft(id) && header(id)) return header(id);
  const inThread = threadId
    ? store.getThreadMessages(accountId, threadId).filter((m) => m.labelIds.includes("DRAFT"))
    : [];
  const last = inThread.at(-1);
  if (last && header(last.id)) return header(last.id);
  const { path, uid, uidValidity } = parseMessageId(id);
  return withImap(accountId, async (client) => {
    if ((await foldersOf(accountId, client)).withRole("DRAFT")?.path !== path) return null;
    const mailbox = await selectFolder(client, path);
    if (mailbox.uidValidity !== uidValidity) return null;
    const [message] = await client.fetch([uid], { envelope: true });
    return message?.envelope?.messageId ?? null;
  });
}

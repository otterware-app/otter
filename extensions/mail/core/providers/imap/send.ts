import { undisturbed } from "@otter/runtime/sql-client";
import * as Effect from "effect/Effect";
import { utf8Encode } from "@otter/shared/bytes";
import { evaluate } from "@otter/runtime/effects";
import { logger } from "@otter/runtime/logger";
import { sendMail, type SmtpError, type ImapClient } from "../../protocols/index.ts";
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
  imapAccess,
  findByMessageId,
  isMessageIdHeader,
  noteSignInFailure,
  selectFolder,
  smtpOptions,
  tagFailure,
  useImapClient,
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

const sender = Effect.fnUntraced(function* (accountId: string, from?: string, draft = false) {
  const account = yield* getAccount(accountId);
  if (!account) return yield* Effect.fail(new Error(`Account not found: ${accountId}`));
  return yield* evaluate(() => senderOf(account, from, { draft }));
});

const submit = Effect.fnUntraced(function* (
  owner: MailboxSession,
  access: ImapAccess,
  from: string,
  to: string[],
  raw: string,
  header: string,
): Effect.fn.Return<void, Error | SendUncertain | SmtpError> {
  const { accountId } = owner;
  yield* evaluate(owner.assertActive);
  if (to.length === 0) return yield* Effect.fail(new Error("Add at least one recipient."));
  const delivery = sendMail(smtpOptions(access), { from, to }, raw);
  yield* delivery.pipe(
    Effect.uninterruptible,
    Effect.catchTag(
      "SmtpError",
      Effect.fnUntraced(function* (error: SmtpError) {
        if (owner.current()) noteSignInFailure(accountId, access, error);
        if (error.uncertain) {
          const filed = inSent(accountId, header).pipe(Effect.orElseSucceed(() => false));
          if (owner.current() && (yield* filed)) return;
          return yield* new SendUncertain({ cause: error });
        }
        tagFailure(error, access.settings.smtp.host, access.settings.username);
        return yield* Effect.fail(error);
      }),
    ),
  );
});

const inSent = (accountId: string, header: string) =>
  useImapClient(
    accountId,
    (client) =>
      Effect.gen(function* () {
        const sent = (yield* foldersOf(accountId, client)).withRole("SENT");
        if (!sent) return false;
        yield* selectFolder(client, sent.path);
        return (yield* findByMessageId(client, header)).length > 0;
      }),
    { retry: false },
  );

/** Files what was just sent in Sent, unless the server already has. In the background: the mail went. */
function fileSent(owner: MailboxSession, raw: string, header: string) {
  const { accountId } = owner;
  const file = Effect.gen(function* () {
    for (const delay of FILED_CHECKS_MS) {
      yield* Effect.sleep(delay);
      if (!owner.current() || (yield* inSent(accountId, header))) return;
    }
    yield* useImapClient(
      accountId,
      (client) =>
        Effect.gen(function* () {
          yield* evaluate(owner.assertActive);
          const sent = yield* ensureFolder(accountId, client, "SENT", "Sent");
          yield* evaluate(owner.assertActive);
          yield* client.append(sent.path, raw, { flags: ["\\Seen"] });
        }),
      { retry: false },
    );
  }).pipe(
    Effect.catch((err) =>
      Effect.sync(() => {
        if (owner.current())
          logger.warn("imap", "Sent, but could not file it in Sent: " + err.message);
      }),
    ),
  );
  return Effect.suspend(() =>
    owner.current()
      ? Effect.asVoid(Effect.forkIn(file, owner.scope, { startImmediately: true }))
      : Effect.void,
  );
}

export const send = Effect.fnUntraced(function* (
  accountId: string,
  mail: OutgoingMail,
): Effect.fn.Return<{ messageId?: string }, Error | SendUncertain> {
  const owner = mailboxSession(accountId);
  const access = yield* imapAccess(accountId);
  yield* evaluate(owner.assertActive);
  const { email, from } = yield* sender(accountId, mail.from);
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
  yield* submit(
    owner,
    access,
    email,
    addressesIn(mail.to, mail.cc, mail.bcc),
    withIds(buildMime(message), header, date),
    header,
  );
  yield* fileSent(owner, withIds(buildMime({ ...message, bcc: mail.bcc }), header, date), header);
  return {};
});

export const sendDraft = Effect.fnUntraced(function* (
  accountId: string,
  draftId: string,
  mail: OutgoingMail,
  context?: SubmissionContext,
) {
  const owner = mailboxSession(accountId);
  const sent = yield* send(accountId, mail);
  if (!owner.current()) return sent;
  yield* deleteDraft(accountId, draftId, context?.expectRevision).pipe(
    Effect.flatMap(({ messageId }) =>
      undisturbed(
        Effect.gen(function* () {
          if (owner.current() && messageId) yield* store.deleteMessage(accountId, messageId);
        }),
      ),
    ),
    Effect.catchTag("DraftChanged", () => Effect.void),
    Effect.catch((error) =>
      Effect.sync(() => {
        if (owner.current())
          logger.warn("imap", `Sent, but couldn't delete its draft: ${String(error)}`);
      }),
    ),
  );
  return sent;
});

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

export const sendRaw = Effect.fnUntraced(function* (accountId: string, raw: string) {
  const owner = mailboxSession(accountId);
  const access = yield* imapAccess(accountId);
  yield* evaluate(owner.assertActive);
  const { email } = yield* sender(accountId);
  const split = /\r?\n\r?\n/.exec(raw);
  const head = split ? raw.slice(0, split.index) : raw;
  const headers = parseHeaders(utf8Encode(head));
  const hidden = withoutBcc(head) + raw.slice(head.length);
  const header = headers["message-id"]?.trim() || newMessageIdHeader(email);
  const complete = headers["message-id"] ? hidden : withIds(hidden, header, new Date());
  yield* submit(
    owner,
    access,
    email,
    addressesIn(headers.to, headers.cc, headers.bcc),
    complete,
    header,
  );
  yield* fileSent(owner, complete, header);
});

/**
 * A draft's versions in Drafts: those SEARCH finds, and the ones the cache
 * knows, checked by UID, since some servers' search lags behind an APPEND.
 */
const versionUids = Effect.fnUntraced(function* (
  accountId: string,
  client: ImapClient,
  draftId: string,
  path: string,
  uidValidity: number,
) {
  const cached = (yield* store.getMessageIdsByHeader(accountId, draftId))
    .map(parseMessageId)
    .filter((ref) => ref.path === path && ref.uidValidity === uidValidity)
    .map((ref) => ref.uid);
  const known = cached.length ? yield* client.fetch(cached, { envelope: true, flags: true }) : [];
  const kept = known
    .filter((m) => m.envelope?.messageId?.trim() === draftId && !m.flags?.includes("\\Deleted"))
    .map((m) => m.uid);
  const found = yield* findByMessageId(client, draftId);
  return [...new Set([...found, ...kept])].sort((a, b) => a - b);
});

const draftVersions = (accountId: string, draftId: string) =>
  useImapClient(accountId, (client) =>
    Effect.gen(function* () {
      const folders = yield* foldersOf(accountId, client);
      const drafts = folders.withRole("DRAFT");
      if (!drafts) return null;
      const { uidValidity } = yield* selectFolder(client, drafts.path);
      const uids = yield* versionUids(accountId, client, draftId, drafts.path, uidValidity);
      return { path: drafts.path, uidValidity, uids };
    }),
  );

const removeUids = Effect.fnUntraced(function* (
  owner: MailboxSession,
  client: ImapClient,
  uids: number[],
) {
  yield* evaluate(owner.assertActive);
  yield* client.store(uids, { add: ["\\Deleted"] });
  yield* expungeOnly(client, uids);
});

/** Adds the draft's new version to Drafts, then removes the ones it replaces. */
const fileDraft = (owner: MailboxSession, draftId: string, raw: string) => {
  const { accountId } = owner;
  const file = Effect.fnUntraced(function* (client: ImapClient) {
    yield* evaluate(owner.assertActive);
    const { path } = yield* ensureFolder(accountId, client, "DRAFT", "Drafts");
    yield* evaluate(owner.assertActive);
    const flags = ["\\Draft", "\\Seen"];
    const appended = yield* client.append(path, raw, { flags });
    const { uidValidity } = yield* selectFolder(client, path);
    yield* evaluate(owner.assertActive);
    if (appended && appended.uidValidity !== uidValidity) return yield* new DraftChanged();
    const versions = yield* versionUids(accountId, client, draftId, path, uidValidity);
    const latest = versions.at(-1);
    if (appended && latest !== undefined && latest > appended.uid) return yield* new DraftChanged();
    const uid = appended?.uid ?? latest;
    const older = uid === undefined ? [] : versions.filter((version) => version < uid);
    if (older.length > 0) yield* removeUids(owner, client, older);
    return { path, uidValidity, uid, older };
  });
  return useImapClient(accountId, file, { retry: false });
};

export const saveDraft = Effect.fnUntraced(function* (accountId: string, draft: DraftSave) {
  const owner = mailboxSession(accountId);
  const { email, from } = yield* sender(accountId, draft.from, true);
  yield* evaluate(owner.assertActive);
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
  const saved = yield* fileDraft(owner, draftId, raw);
  yield* undisturbed(
    Effect.gen(function* () {
      yield* evaluate(owner.assertActive);
      for (const uid of saved.older)
        yield* store.deleteMessage(accountId, messageId(saved.uidValidity, uid, saved.path));
    }),
  );
  return {
    draftId,
    messageId: saved.uid ? messageId(saved.uidValidity, saved.uid, saved.path) : undefined,
    threadId: threadIdOf(references, null, draftId, draft.subject) ?? undefined,
  };
});

export const deleteDraft = Effect.fnUntraced(function* (
  accountId: string,
  draftId: string,
  expectRevision?: string,
): Effect.fn.Return<{ messageId?: string }, Error | DraftChanged> {
  const owner = mailboxSession(accountId);
  const found = yield* draftVersions(accountId, draftId);
  yield* evaluate(owner.assertActive);
  if (!found || found.uids.length === 0) return {};
  const ids = found.uids.map((uid) => messageId(found.uidValidity, uid, found.path));
  if (expectRevision && ids.at(-1) !== expectRevision) return yield* new DraftChanged();
  yield* useImapClient(accountId, (client) =>
    selectFolder(client, found.path, found.uidValidity).pipe(
      Effect.andThen(removeUids(owner, client, found.uids)),
    ),
  );
  yield* undisturbed(
    Effect.gen(function* () {
      yield* evaluate(owner.assertActive);
      for (const id of ids.slice(0, -1)) yield* store.deleteMessage(accountId, id);
    }),
  );
  return { messageId: ids.at(-1) };
});

export const getDraftVersion = (accountId: string, draftId: string) =>
  Effect.map(draftVersions(accountId, draftId), (found) => {
    const uid = found?.uids.at(-1);
    return found && uid !== undefined ? messageId(found.uidValidity, uid, found.path) : null;
  });

export const findDraftId = Effect.fnUntraced(function* (accountId: string, id: string) {
  const isDraft = (yield* store.getMessageLabelIds(accountId, id))?.includes("DRAFT");
  const header = (yield* store.getStoredReplyHeaders(accountId, id)).messageIdHeader;
  if (isDraft && header) return header;
  const { path, uid, uidValidity } = yield* evaluate(() => parseMessageId(id));
  return yield* useImapClient(accountId, (client) =>
    Effect.gen(function* () {
      if ((yield* foldersOf(accountId, client)).withRole("DRAFT")?.path !== path) return null;
      const mailbox = yield* selectFolder(client, path);
      if (mailbox.uidValidity !== uidValidity) return null;
      const [message] = yield* client.fetch([uid], { envelope: true });
      return message?.envelope?.messageId ?? null;
    }),
  );
});

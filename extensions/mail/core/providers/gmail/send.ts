import * as Effect from "effect/Effect";
import { attempt, evaluate } from "@otter/runtime/effects";
import type { MailAccount } from "@otter/contracts/mail-model";
import { toBase64Url, utf8Encode } from "@otter/shared/bytes";
import { getAccount } from "@otter/runtime/connections/account-store";
import { buildMime, completeAddresses, newMessageIdHeader, senderOf } from "../../outgoing.ts";
import { mailboxSession } from "@otter/runtime/connections/session";
import type { SendUncertain, DraftSave, OutgoingMail } from "../provider.ts";
import * as answers from "./answers.ts";
import { askGmail, submitGmail } from "./request.ts";

function encodeMessage(raw: string, threadId?: string) {
  return { raw: toBase64Url(utf8Encode(raw)), threadId };
}

function compose(
  accountId: string,
  account: MailAccount | null,
  mail: OutgoingMail,
  messageId?: string,
) {
  const draft = !messageId;
  const from = account
    ? senderOf(account, mail.from, { name: account.name, draft }).from
    : accountId;
  const raw = buildMime({
    ...mail,
    from,
    messageId,
    to: draft ? completeAddresses(mail.to) : mail.to,
    cc: draft && mail.cc ? completeAddresses(mail.cc) : mail.cc,
    bcc: draft && mail.bcc ? completeAddresses(mail.bcc) : mail.bcc,
  });
  return encodeMessage(raw, mail.threadId);
}

const deliver = Effect.fnUntraced(function* (
  accountId: string,
  params: OutgoingMail,
  draftId?: string,
): Effect.fn.Return<{ ok: true; messageId?: string }, Error | SendUncertain> {
  const owner = mailboxSession(accountId);
  const account = yield* attempt(() => getAccount(accountId));
  yield* evaluate(owner.assertActive);
  const messageId = newMessageIdHeader(account?.email ?? accountId);
  const message = yield* evaluate(() => compose(accountId, account, params, messageId));
  const submit = submitGmail(accountId, draftId ? "/drafts/send" : "/messages/send", {
    method: "POST",
    body: draftId ? { id: draftId, message } : message,
  });
  const inSent = Effect.suspend(() => {
    const q = encodeURIComponent(`rfc822msgid:${messageId} in:sent`);
    return askGmail(answers.found, accountId, `/messages?q=${q}&maxResults=1`);
  });
  return yield* submit.pipe(
    Effect.map((id) => ({ ok: true as const, messageId: id })),
    Effect.catchTag("SendUncertain", (uncertain) =>
      Effect.gen(function* () {
        if (!owner.current()) return yield* uncertain;
        const { messages } = yield* inSent.pipe(Effect.mapError(() => uncertain));
        const id = messages?.[0]?.id;
        return id && owner.current() ? { ok: true as const, messageId: id } : yield* uncertain;
      }),
    ),
  );
});

export const sendMessage = (accountId: string, params: OutgoingMail) => deliver(accountId, params);

export const sendDraft = (accountId: string, draftId: string, params: OutgoingMail) =>
  deliver(accountId, params, draftId);

export const sendRawMessage = (accountId: string, raw: string, threadId?: string) =>
  Effect.asVoid(
    Effect.suspend(() =>
      submitGmail(accountId, "/messages/send", {
        method: "POST",
        body: encodeMessage(raw, threadId),
      }),
    ),
  );

export const saveDraft = Effect.fnUntraced(function* (accountId: string, params: DraftSave) {
  const owner = mailboxSession(accountId);
  const account = yield* attempt(() => getAccount(accountId));
  yield* evaluate(owner.assertActive);
  const message = yield* evaluate(() => compose(accountId, account, params));
  const { draftId } = params;
  const saved = yield* askGmail(
    answers.savedDraft,
    accountId,
    draftId ? `/drafts/${draftId}` : "/drafts",
    { method: draftId ? "PUT" : "POST", body: { id: draftId || undefined, message } },
  );
  return {
    draftId: saved.id,
    messageId: saved.message?.id,
    threadId: saved.message?.threadId,
  };
});

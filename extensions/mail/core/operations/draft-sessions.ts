import { undisturbed } from "@otter/runtime/sql-client";
import * as Effect from "effect/Effect";
import { evaluate } from "@otter/runtime/effects";
import {
  mailboxSession,
  mailboxState,
  type MailboxSession,
} from "@otter/runtime/connections/session";
import { serialByKeys } from "@otter/runtime/serial";
import { logger } from "@otter/runtime/logger";
import { sha256Hex } from "@otter/shared/bytes";
import { attachmentFingerprint } from "../outgoing.ts";
import { getAccount } from "@otter/runtime/connections/account-store";
import * as mailStore from "../storage/mail-store.ts";
import type { ComposeAttachment, MailAccount, MessageSummary } from "@otter/contracts/mail-model";

const drafts = mailboxState(() => ({
  sessions: new Map<string, { id: string; revision?: string }>(),
  saved: new Map<string, { fingerprint: string; messageId?: string; revision?: string }>(),
  serial: serialByKeys<string>(),
}));

export type DraftSession = ReturnType<typeof draftSession>;

export function draftSession(accountId: string, key?: string, requested?: string) {
  const owner = mailboxSession(accountId);
  const state = drafts(owner);
  const composer = () => (key ? state.sessions.get(key) : undefined);
  const current = () => requested ?? composer()?.id;
  return {
    owner,
    key,
    get draftId() {
      return current();
    },
    get savedRevision() {
      const id = current();
      if (!id) return;
      const saved = composer();
      return saved?.id === id ? saved.revision : state.saved.get(id)?.revision;
    },
    saved(id: string) {
      return state.saved.get(id);
    },
    remember(id: string, fingerprint: string, messageId?: string, revision?: string) {
      if (key) state.sessions.set(key, { id, revision });
      state.saved.set(id, { fingerprint, messageId, revision });
    },
    forget(id: string) {
      const saved = composer();
      if (key && saved?.id === id) {
        state.sessions.delete(key);
        if (saved.revision && saved.revision !== state.saved.get(id)?.revision) return;
      }
      state.saved.delete(id);
    },
    // An autosave can be pending in this composer or a different window on the same draft.
    run<A, E, R>(work: Effect.Effect<A, E, R>) {
      return Effect.suspend(() => {
        const id = current();
        const keys = key ? ["composer:" + key] : [];
        if (id) keys.push("draft:" + id);
        return state.serial(keys, Effect.andThen(evaluate(owner.assertActive), work));
      });
    },
  };
}

export type DraftContent = {
  from?: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  body: string;
  bodyHtml?: string;
  attachments?: ComposeAttachment[];
};

export const draftFingerprint = (content: DraftContent) =>
  Effect.gen(function* () {
    const attachments = content.attachments?.length
      ? yield* attachmentFingerprint(content.attachments)
      : "";
    const parts = [
      content.from ?? "",
      content.to,
      content.cc ?? "",
      content.bcc ?? "",
      content.subject,
      content.body,
      content.bodyHtml ?? "",
      attachments,
    ];
    return yield* sha256Hex(JSON.stringify(parts));
  });

/**
 * Mirrors a saved draft into the cache from what was just saved — no Gmail
 * read-back, so a save costs one round trip — and records its draft id so
 * reopening it needs no Gmail lookup. With attachments only the summary is
 * mirrored (the cache's attachment list comes from Gmail's ids).
 */
export const mirrorDraft = (
  owner: MailboxSession,
  res: { draftId: string; messageId?: string; threadId?: string; revision?: string },
  content: DraftContent,
  sessionKey?: string,
) => {
  const { messageId } = res;
  if (!messageId || !owner.current()) return Effect.void;
  const { accountId } = owner;
  const mirror = Effect.fnUntraced(function* (account: MailAccount | null) {
    if (!owner.current()) return;
    const labels = yield* mailStore.getMessageLabelIds(accountId, messageId);
    const labelIds = labels?.includes("DRAFT") ? labels : ["DRAFT"];
    const summary: MessageSummary = {
      id: messageId,
      threadId: res.threadId ?? messageId,
      fromName: account?.displayName || account?.name || "",
      fromEmail: content.from || account?.email || accountId,
      to: content.to,
      subject: content.subject,
      snippet: content.body.replace(/\s+/g, " ").trim().slice(0, 200),
      date: Date.now(),
      unread: labelIds.includes("UNREAD"),
      starred: labelIds.includes("STARRED"),
      labelIds,
      draftRevision: res.revision,
      cc: content.cc ?? "",
      hasAttachments: (content.attachments?.length ?? 0) > 0,
    };
    if (summary.hasAttachments) {
      yield* mailStore.invalidateMessageDetail(accountId, messageId);
      yield* mailStore.upsertMessages(accountId, [summary], { counted: true });
    } else {
      yield* mailStore.upsertMessageDetail(
        accountId,
        {
          ...summary,
          bcc: content.bcc,
          bodyHtml: content.bodyHtml ?? null,
          bodyText: content.body,
          attachments: [],
        },
        { counted: true },
      );
    }
    yield* mailStore.setDraftId(accountId, messageId, res.draftId, sessionKey);
    yield* mailStore.deleteOlderDraftVersions(accountId, res.draftId, messageId);
  }, undisturbed);
  return getAccount(accountId).pipe(
    Effect.flatMap((account) => mirror(account)),
    Effect.catch((error) =>
      Effect.sync(() => {
        if (owner.current())
          logger.failure("mail", "Could not update the local copy of a saved draft", error);
      }),
    ),
  );
};

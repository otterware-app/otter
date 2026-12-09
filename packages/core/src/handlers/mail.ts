import {
  holdForReview,
  scheduleSend,
  snoozeThread,
  listSchedules,
  cancelSchedule,
  removeAccountSchedules,
  futureTime,
} from "../services/mail-schedule.ts";
import { forgetCalendarAccount } from "../services/calendar-sync.ts";

import {
  GMAIL_CAPABILITIES,
  inThreadChange,
  isFolderLabel,
  landLabelChange,
  type Landing,
} from "@otter/contracts";
import { ALIAS_PICTURES_MAX, isMailboxPicture } from "@otter/contracts/relay";

import { fromBase64 } from "../bytes.ts";
import { SignInCancelledError } from "../google.ts";
import { broadcast, handle, registeredHandlers } from "../ipc.ts";
import { UserError } from "../logger.ts";
import { platform } from "../platform.ts";
import { capabilitiesOf, findProvider, isSignedIn, providerFor } from "../providers/index.ts";
import { DraftChanged, SendUncertain } from "../providers/provider.ts";
import {
  getAccount,
  keepsSendAsOnDevice,
  listAccounts,
  providerKindOf,
  removeAccount as storeRemoveAccount,
  servicesToAsk,
  setGrantedServices,
  updateAccount as storeUpdateAccount,
} from "../services/account-store.ts";
import {
  getAttachmentBytes,
  getAttachmentData,
  saveAttachment,
} from "../services/attachment-cache.ts";
import { proxyRemoteImage } from "../services/image-proxy.ts";
import { openMessage } from "../services/open-message.ts";
import { deleteImapPassword } from "../services/imap-passwords.ts";
import { MAX_ATTACHMENT_TOTAL_BYTES, pickComposeAttachments } from "../services/outgoing.ts";
import * as mailStore from "../services/mail-store.ts";
import {
  IPC_WRITE_BUDGET_MS,
  finishInBackground,
  runAsTask,
  settleWrite,
  sleep,
} from "./ipc-budget.ts";
import { forgetLiveCursors, pageWithLiveFill, reconcileUnread } from "./live-paging.ts";
import { trackLabelWrite } from "../services/pending-label-writes.ts";
import {
  draftFingerprint,
  draftSessionId,
  forgetSaved,
  mirrorDraft,
  queueDraftSave,
  rememberSaved,
  rememberSessionDraft,
  savedDraft,
  sessionDraftId,
  settledSessionDraft,
  takeSessionDraft,
  type DraftContent,
} from "./draft-sessions.ts";
import * as mailSync from "../services/mail-sync.ts";
import { accountAdded, accountEdited, accountRemoved } from "../services/linked-accounts.ts";
import { getSenderAvatar } from "../services/avatar-store.ts";
import { updateDockBadge } from "../services/notifier.ts";
import { refreshProfiles } from "../services/google-profile.ts";
import { forgetRefusals } from "../services/connections.ts";
import {
  refreshSignatures,
  saveAliasMailboxes,
  saveSendAs,
  saveSignature,
} from "../services/signatures.ts";
import { aliasScope, resolveMailbox, restScope } from "../services/alias-mailboxes.ts";
import { suggestSendAs } from "../services/send-as-suggestions.ts";
import { ALL_MAIL_LABEL_ID } from "../types.ts";
import type { ComposeAttachment, MessageDetail } from "../types.ts";
import type { ScopedRule } from "../services/mail-store.ts";

const LOCAL_PAGE_SIZE = 50;

export async function removeLocalAccount(accountId: string): Promise<void> {
  removeAccountSchedules(accountId);
  mailSync.forgetAccount(accountId);
  forgetLiveCursors(accountId);
  forgetCalendarAccount(accountId);
  await findProvider(accountId)?.removeAccount(accountId);
  if (providerKindOf(accountId) === "imap") await deleteImapPassword(accountId);
  await storeRemoveAccount(accountId);
  mailStore.removeAccountData(accountId);
  updateDockBadge();
}

async function replyHeaders(
  accountId: string,
  messageId: string,
): Promise<{ inReplyTo?: string; references?: string }> {
  let headers = mailStore.getStoredReplyHeaders(accountId, messageId);
  if (!headers.messageIdHeader) {
    try {
      headers = await providerFor(accountId).getReplyHeaders(accountId, messageId);
      mailStore.setReplyHeaders(
        accountId,
        messageId,
        headers.messageIdHeader,
        headers.referencesHeader,
      );
    } catch (err) {
      console.log("[gmail:replyHeaders] fetch failed", { error: String(err) });
    }
  }
  if (!headers.messageIdHeader) return {};
  return {
    inReplyTo: headers.messageIdHeader,
    references: headers.referencesHeader
      ? `${headers.referencesHeader} ${headers.messageIdHeader}`
      : headers.messageIdHeader,
  };
}

async function refreshLabels(accountId: string): Promise<void> {
  mailStore.upsertLabels(accountId, await providerFor(accountId).listLabels(accountId));
}

async function refreshMetadata(accountId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const fresh = await providerFor(accountId).getSummaries(accountId, ids);
  mailStore.upsertMessages(accountId, fresh, { counted: true });
  updateDockBadge();
}

/** Applies a label change to the local cache and returns an exact undo: only
 *  labels that actually changed on each message are restored, so undoing
 *  "remove INBOX" never adds INBOX to a thread's sent replies. Where Archive
 *  is a folder, mail leaving the inbox lands in it (landLabelChange). */
function applyLocalLabelChange(
  accountId: string,
  messageIds: string[],
  add: string[],
  remove: string[],
  landing: Landing,
): () => void {
  const undo = messageIds.flatMap((id) => {
    const prior = mailStore.getMessageLabelIds(accountId, id);
    if (!prior) return [];
    const landed = landLabelChange(prior, add, remove, landing);
    const reAdd = landed.remove.filter((l) => prior.includes(l));
    const reRemove = landed.add.filter((l) => !prior.includes(l));
    mailStore.applyLabelChange(accountId, id, landed.add, landed.remove);
    return [{ id, reAdd, reRemove }];
  });
  updateDockBadge();
  return () => {
    for (const u of undo) mailStore.applyLabelChange(accountId, u.id, u.reAdd, u.reRemove);
    updateDockBadge();
  };
}

const lastWrites = new Map<string, Promise<void>>();

/**
 * Runs `write` once the earlier writes to any of these messages are done, so
 * Gmail gets them in the order the user made them: trash then undo must not
 * land as untrash then trash (the mail would stay trashed, and "Undone" lie).
 */
function afterEarlierWrites(
  accountId: string,
  messageIds: string[],
  write: () => Promise<unknown>,
): Promise<unknown> {
  const keys = messageIds.map((id) => `${accountId}:${id}`);
  const earlier = keys.flatMap((key) => lastWrites.get(key) ?? []);
  const running = Promise.all(earlier).then(write);
  const done = running.then(
    () => {},
    () => {},
  );
  for (const key of keys) lastWrites.set(key, done);
  void done.then(() => {
    for (const key of keys) if (lastWrites.get(key) === done) lastWrites.delete(key);
  });
  return running;
}

function settleLabelWrite(
  channel: string,
  accountId: string,
  messageIds: string[],
  add: string[],
  remove: string[],
  write: () => Promise<unknown>,
  { thread = false } = {},
): Promise<{ ok: true; pending?: boolean }> {
  const landing = { archiveFolder: capabilitiesOf(accountId)?.archiveFolder, thread };
  const revert = applyLocalLabelChange(accountId, messageIds, add, remove, landing);
  const tracked = trackLabelWrite(accountId, messageIds, add, remove, landing);
  const running = afterEarlierWrites(accountId, messageIds, write);
  running.then(tracked.settled, tracked.dropped);
  return settleWrite(channel, running, revert);
}

/** The folder a conversation was acted on from, where Archive is a folder: one it has. */
function actedFrom(accountId: string, from: string | undefined): string | undefined {
  if (!from || !capabilitiesOf(accountId)?.archiveFolder) return undefined;
  if (from === ALL_MAIL_LABEL_ID || !isFolderLabel(from)) return undefined;
  return mailStore.getLabels(accountId).some((l) => l.id === from) ? from : undefined;
}

/** The cached messages of a conversation a change on it takes (contracts' `inThreadChange`). */
function threadMessageIds(
  accountId: string,
  threadId: string,
  add: string[],
  remove: string[],
  from: string | undefined,
): string[] {
  const scoped = !!capabilitiesOf(accountId)?.archiveFolder;
  return mailStore
    .getThreadMessages(accountId, threadId)
    .filter((m) => !scoped || inThreadChange(m.labelIds, add, remove, from))
    .map((m) => m.id);
}

/** A combined list's rules, each alias mailbox's with what tells its mail apart. */
function parseRules(raw: unknown): Promise<ScopedRule[]> {
  if (!Array.isArray(raw)) return Promise.resolve([]);
  return Promise.all(
    raw
      .map((r) => r as Record<string, unknown>)
      .filter((r) => typeof r?.accountId === "string")
      .map(async (r) => {
        const accountId = r.accountId as string;
        const alias = typeof r.alias === "string" ? r.alias.toLowerCase() : undefined;
        return {
          accountId,
          allOf: Array.isArray(r.allOf)
            ? r.allOf.filter((x): x is string => typeof x === "string")
            : [],
          noneOf: Array.isArray(r.noneOf)
            ? r.noneOf.filter((x): x is string => typeof x === "string")
            : [],
          ...(alias ? { alias, scope: await aliasScope(accountId, alias) } : {}),
        };
      }),
  );
}

function assertString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Invalid parameter: "${name}" must be a non-empty string.`);
  }
  return value;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((v) => typeof v === "string")
    ? (value as string[])
    : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function parseAttachments(raw: unknown): ComposeAttachment[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw
    .map((a) => a as Record<string, unknown>)
    .filter(
      (a) =>
        typeof a?.name === "string" &&
        typeof a?.mimeType === "string" &&
        typeof a?.base64 === "string",
    )
    .map((a) => ({
      name: a.name as string,
      mimeType: a.mimeType as string,
      size: typeof a.size === "number" ? a.size : Math.floor(((a.base64 as string).length * 3) / 4),
      base64: a.base64 as string,
    }));
  return list.length > 0 ? list : undefined;
}

/** The draft a composer is sending, saved with what it sends; undefined when there's none, or saving failed. */
async function finalDraft(
  accountId: string,
  sessionId: string,
  askedDraft: string | undefined,
  content: DraftContent,
  threadId: string | undefined,
): Promise<string | undefined> {
  const draftId = askedDraft ?? (await settledSessionDraft(sessionId));
  if (!draftId) return undefined;
  try {
    return await queueDraftSave(sessionId, async () => {
      const fingerprint = await draftFingerprint(content);
      if (savedDraft(draftId)?.fingerprint === fingerprint) return draftId;
      const res = await providerFor(accountId).saveDraft(accountId, {
        ...content,
        draftId,
        threadId,
      });
      rememberSessionDraft(sessionId, res.draftId);
      rememberSaved(res.draftId, fingerprint, res.messageId);
      await mirrorDraft(accountId, res, content);
      return res.draftId;
    });
  } catch (err) {
    console.log("[gmail:sendMessage] couldn't save the draft; sending directly", {
      error: String(err),
    });
    return undefined;
  }
}

/** By id, or by composer session (its first save's reply may never have reached the renderer). */
async function deleteComposerDraft(
  accountId: string,
  sessionId: string,
  askedDraft: string | undefined,
): Promise<void> {
  const sessionDraft = await takeSessionDraft(sessionId);
  const draftId = askedDraft ?? sessionDraft;
  if (!draftId) return;
  forgetSaved(draftId);
  const provider = providerFor(accountId);
  const res = await provider.deleteDraft(accountId, draftId).catch((err: unknown) => {
    if (provider.errorKind(err) !== "notFound") throw err;
    console.log("[gmail:deleteDraft] already gone", { draftId });
    return { messageId: undefined };
  });
  if (res.messageId) mailStore.deleteMessage(accountId, res.messageId);
}

// Deleted elsewhere: drop the stale row, as sync would, instead of failing the write.
function forgetIfGone(accountId: string, messageId: string, err: unknown): void {
  if (providerFor(accountId).errorKind(err) !== "notFound") throw err;
  console.log("[mail] gone", { accountId, messageId });
  mailSync.forgetMessage(accountId, messageId);
}

const logDraftLeft = (err: unknown) =>
  console.log("[gmail:sendMessage] sent; its draft is left", { error: String(err) });

// IMAP keeps a copy of a message per address it was delivered to (alias mailboxes): the reader
// shows it once, so reading, flagging and moving it take every copy.
function copiesOf(accountId: string, messageId: string, sameFolder: boolean): string[] {
  return providerKindOf(accountId) === "imap"
    ? mailStore.getCopies(accountId, messageId, sameFolder)
    : [messageId];
}

/** Why the OS couldn't open a file names its path: the user sees it, reports don't. */
async function openUserFile(name: string, bytes: Uint8Array): Promise<void> {
  try {
    await platform().userFiles.open(name, bytes);
  } catch (error) {
    throw new UserError(
      error instanceof Error ? error.message : String(error),
      "Couldn't open an attachment.",
    );
  }
}

export function registerMailHandlers(): void {
  handle("gmail:listSchedules", () => listSchedules());
  handle("gmail:scheduleMessage", (params: unknown) => {
    const p = params as Record<string, unknown>;
    futureTime(p?.scheduledAt);
    return runAsTask(asString(p?.taskId), async () =>
      registeredHandlers().get("gmail:sendMessage")!(params),
    );
  });
  handle("gmail:cancelSchedule", (params: unknown) => {
    const p = params as Record<string, unknown>;
    return runAsTask(asString(p?.taskId), () => cancelSchedule(assertString(p?.id, "id")));
  });
  handle("gmail:snoozeThread", (params: unknown) => {
    const p = params as Record<string, unknown>;
    return runAsTask(asString(p?.taskId), () =>
      snoozeThread(
        assertString(p?.accountId, "accountId"),
        assertString(p?.threadId, "threadId"),
        futureTime(p?.dueAt),
      ),
    );
  });
  handle("gmail:listAccounts", async () => {
    console.log("[gmail:listAccounts]", {});
    try {
      const accounts = await listAccounts();
      return accounts.map((account) => ({
        ...account,
        capabilities: capabilitiesOf(account) ?? GMAIL_CAPABILITIES,
        ...(isSignedIn(account) ? {} : { signedOut: true }),
      }));
    } catch (err) {
      console.log("[gmail:listAccounts] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:addAccount", async (params: unknown) => {
    const p = params as Record<string, unknown> | undefined;
    const email = asString(p?.email);
    console.log("[gmail:addAccount]", { email, services: p?.services });
    try {
      const services = await servicesToAsk(email, p?.services);
      const signedIn = await platform().google.addAccount(email, services);
      const account = {
        ...(await setGrantedServices(signedIn.id, services, signedIn.granted)),
        capabilities: signedIn.capabilities,
      };
      forgetRefusals(account.id);
      mailSync.syncAccount(account.id, { force: true });
      void accountAdded(account);
      void refreshSignatures();
      // The browser sign-in outlasts the renderer's IPC timeout, so the caller
      // usually never sees this return — tell every window to reload accounts.
      broadcast("gmail:accounts-changed");
      return account;
    } catch (err) {
      if (err instanceof SignInCancelledError) return null;
      console.log("[gmail:addAccount] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:refreshSignatures", async () => {
    void refreshSignatures();
    void refreshProfiles();
  });

  handle("gmail:cancelAddAccount", async () => {
    platform().google.cancelSignIn();
    platform().microsoft?.cancelSignIn();
  });

  handle("gmail:removeAccount", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:removeAccount]", { accountId: p?.accountId });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const account = await getAccount(accountId);
      await removeLocalAccount(accountId);
      if (account) void accountRemoved(account.email);
      return { ok: true as const };
    } catch (err) {
      console.log("[gmail:removeAccount] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:updateAccount", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:updateAccount]", { accountId: p?.accountId });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const displayName = asString(p?.displayName);
      const color = asString(p?.color);
      const signature = asString(p?.signature);
      // "" removes it.
      const customPicture = asString(p?.customPicture);
      if (customPicture && !isMailboxPicture(customPicture)) {
        throw new Error("That picture is too large, or isn't an image.");
      }
      // { address, picture }: one alias mailbox's; "" removes it.
      const aliasPicture = p?.aliasPicture as { address?: unknown; picture?: unknown } | undefined;
      let aliasPictures: Record<string, string> | undefined;
      if (aliasPicture) {
        const address = assertString(aliasPicture.address, "aliasPicture.address").toLowerCase();
        const picture = asString(aliasPicture.picture) ?? "";
        if (picture && !isMailboxPicture(picture)) {
          throw new Error("That picture is too large, or isn't an image.");
        }
        const { [address]: _, ...others } = (await getAccount(accountId))?.aliasPictures ?? {};
        aliasPictures = picture ? { ...others, [address]: picture } : others;
        if (Object.keys(aliasPictures).length > ALIAS_PICTURES_MAX) {
          throw new Error(`Up to ${ALIAS_PICTURES_MAX} addresses of a mailbox can have a picture.`);
        }
      }
      let updated = await storeUpdateAccount(accountId, {
        displayName,
        color,
        customPicture,
        aliasPictures,
      });
      if (signature !== undefined) updated = await saveSignature(updated, signature);
      if (Array.isArray(p?.sendAs)) updated = await saveSendAs(updated, p.sendAs);
      if (Array.isArray(p?.aliasMailboxes)) {
        updated = await saveAliasMailboxes(updated, p.aliasMailboxes);
      }
      broadcast("gmail:accounts-changed");
      const edited = Object.entries({ displayName, color, customPicture, aliasPictures })
        .filter(([, value]) => value !== undefined)
        .map(([field]) => field as "displayName" | "color" | "customPicture" | "aliasPictures");
      if (edited.length > 0) void accountEdited(updated, edited);
      updateDockBadge();
      return updated;
    } catch (err) {
      console.log("[gmail:updateAccount] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:listLabels", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:listLabels]", { accountId: p?.accountId });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      mailSync.syncAccount(accountId);
      const alias = asString(p?.alias);
      if (alias) return mailStore.getAliasLabels(accountId, await aliasScope(accountId, alias));
      let labels = mailStore.getLabels(accountId);
      if (labels.length === 0) {
        labels = await providerFor(accountId).listLabels(accountId);
        mailStore.upsertLabels(accountId, labels);
      }
      const rest = await restScope(accountId);
      return rest ? mailStore.withoutAliasMail(accountId, labels, rest) : labels;
    } catch (err) {
      console.log("[gmail:listLabels] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:createLabel", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:createLabel]", { accountId: p?.accountId, name: p?.name });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const name = assertString(p?.name, "name");
      // Gmail assigns the id, so this one waits; mirror it so the renderer's
      // refetch (served from the cache) keeps showing the new label.
      const label = await providerFor(accountId).createLabel(accountId, name);
      mailStore.putLabel(accountId, label);
      return label;
    } catch (err) {
      console.log("[gmail:createLabel] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:updateLabel", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:updateLabel]", {
      accountId: p?.accountId,
      labelId: p?.labelId,
      name: p?.name,
    });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const labelId = assertString(p?.labelId, "labelId");
      const name = asString(p?.name);
      const colorRaw = p?.color as Record<string, unknown> | undefined;
      const color = colorRaw
        ? {
            backgroundColor: assertString(colorRaw.backgroundColor, "color.backgroundColor"),
            textColor: assertString(colorRaw.textColor, "color.textColor"),
          }
        : undefined;
      const revert = mailStore.editLabelLocally(accountId, labelId, { name, color });
      return await settleWrite(
        "gmail:updateLabel",
        providerFor(accountId)
          .updateLabel(accountId, { labelId, name, color })
          .then(() => refreshLabels(accountId)),
        revert,
      );
    } catch (err) {
      console.log("[gmail:updateLabel] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:deleteLabel", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:deleteLabel]", { accountId: p?.accountId, labelId: p?.labelId });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const labelId = assertString(p?.labelId, "labelId");
      const provider = providerFor(accountId);
      const revert =
        provider.capabilities.foldersAndCategories && labelId.startsWith("folder:")
          ? () => {}
          : mailStore.removeLabelLocally(accountId, labelId);
      return await settleWrite(
        "gmail:deleteLabel",
        provider.deleteLabel(accountId, labelId).then(() => refreshLabels(accountId)),
        revert,
      );
    } catch (err) {
      console.log("[gmail:deleteLabel] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:listMessages", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:listMessages]", {
      accountId: p?.accountId,
      labelIds: p?.labelIds,
      pageToken: p?.pageToken,
      maxResults: p?.maxResults,
    });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const labelIds = asStringArray(p?.labelIds);
      const aliasId = asString(p?.alias);
      const scope = aliasId ? await aliasScope(accountId, aliasId) : await restScope(accountId);
      const pageToken = asString(p?.pageToken);
      const maxResults = asNumber(p?.maxResults) ?? LOCAL_PAGE_SIZE;

      const labelId = labelIds?.[0] ?? "INBOX";
      const offset = pageToken ? Number.parseInt(pageToken, 10) || 0 : 0;

      if (offset === 0) void reconcileUnread(accountId, labelId);

      mailSync.syncAccount(accountId);

      const liveLabelId = labelId === ALL_MAIL_LABEL_ID ? null : labelId;
      const page = await pageWithLiveFill([{ accountId, labelId: liveLabelId }], maxResults, () =>
        mailStore.getThreadsPage(accountId, labelId, offset, maxResults, scope),
      );
      return {
        messages: page.messages,
        // Continue after the rows actually returned: short pages grow as the
        // cache fills, and a fixed stride would skip what arrived in between.
        nextPageToken: page.more ? String(offset + page.messages.length) : undefined,
      };
    } catch (err) {
      console.log("[gmail:listMessages] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:searchMessages", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:searchMessages]", {
      q: p?.q,
      accountId: p?.accountId,
      labelId: p?.labelId,
      ruleCount: Array.isArray(p?.rules) ? p.rules.length : undefined,
      starred: p?.starred,
      important: p?.important,
      hasAttachments: p?.hasAttachments,
      withinDays: p?.withinDays,
      pageToken: p?.pageToken,
    });
    try {
      const q = asString(p?.q) ?? "";
      const mailbox = asString(p?.accountId);
      const { accountId, scope } = mailbox
        ? await resolveMailbox(mailbox)
        : { accountId: null, scope: undefined };
      const labelId = asString(p?.labelId);
      const rules = p?.rules === undefined ? undefined : await parseRules(p.rules);
      const pageToken = asString(p?.pageToken);
      const maxResults = asNumber(p?.maxResults) ?? LOCAL_PAGE_SIZE;
      const offset = pageToken ? Number.parseInt(pageToken, 10) || 0 : 0;

      const page = mailStore.searchMessages(q, accountId, offset, maxResults, {
        labelId,
        mailbox: scope,
        rules,
        unread: p?.unread === true || undefined,
        starred: p?.starred === true || undefined,
        important: p?.important === true || undefined,
        hasAttachments: p?.hasAttachments === true || undefined,
        withinDays: asNumber(p?.withinDays),
      });
      return {
        messages: page.messages,
        nextPageToken: page.hasMore ? String(offset + maxResults) : undefined,
      };
    } catch (err) {
      console.log("[gmail:searchMessages] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:listCombinedMessages", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:listCombinedMessages]", {
      ruleCount: Array.isArray(p?.rules) ? p.rules.length : 0,
      pageToken: p?.pageToken,
    });
    try {
      const rules = await parseRules(p?.rules);
      const pageToken = asString(p?.pageToken);
      const maxResults = asNumber(p?.maxResults) ?? LOCAL_PAGE_SIZE;
      const offset = pageToken ? Number.parseInt(pageToken, 10) || 0 : 0;

      void mailSync.syncAllAccounts();

      const sources = rules.map((r) => ({ accountId: r.accountId, labelId: r.allOf[0] ?? null }));
      const page = await pageWithLiveFill(sources, maxResults, () =>
        mailStore.getCombinedThreadsByRules(rules, offset, maxResults),
      );
      return {
        messages: page.messages,
        nextPageToken: page.more ? String(offset + page.messages.length) : undefined,
      };
    } catch (err) {
      console.log("[gmail:listCombinedMessages] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:countCombinedMessages", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    try {
      return mailStore.countCombinedByRules(await parseRules(p?.rules));
    } catch (err) {
      console.log("[gmail:countCombinedMessages] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:getCachedMessages", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    const items = Array.isArray(p?.items)
      ? (p.items as Array<{ accountId?: unknown; messageId?: unknown; threadId?: unknown }>)
      : [];
    const alias = asString(p?.alias)?.toLowerCase();
    const messages: Array<{
      accountId: string;
      messageId: string;
      detail: NonNullable<ReturnType<typeof mailStore.getMessageDetail>>;
    }> = [];
    const threads: Array<{
      accountId: string;
      threadId: string;
      messages: ReturnType<typeof mailStore.getThreadMessages>;
    }> = [];
    const seenThreads = new Set<string>();
    for (const item of items.slice(0, 20)) {
      if (typeof item.accountId !== "string" || typeof item.messageId !== "string") continue;
      const detail = mailStore.getMessageDetail(item.accountId, item.messageId);
      if (detail) {
        messages.push({ accountId: item.accountId, messageId: item.messageId, detail });
      }
      const tid =
        typeof item.threadId === "string" && item.threadId ? item.threadId : item.messageId;
      const tkey = `${item.accountId}:${tid}`;
      if (!seenThreads.has(tkey)) {
        seenThreads.add(tkey);
        const thread =
          providerKindOf(item.accountId) === "imap"
            ? mailStore.getThreadForReading(item.accountId, tid, alias)
            : mailStore.getThreadMessages(item.accountId, tid);
        if (thread.length > 0) {
          threads.push({ accountId: item.accountId, threadId: tid, messages: thread });
        }
      }
    }
    return { messages, threads };
  });

  handle("gmail:getMessage", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    const prefetch = p?.prefetch === true;
    console.log("[gmail:getMessage]", {
      accountId: p?.accountId,
      messageId: p?.messageId,
      ...(prefetch ? { prefetch: true } : {}),
    });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const messageId = assertString(p?.messageId, "messageId");
      return await openMessage(accountId, messageId, prefetch ? { prefetch: true } : undefined);
    } catch (err) {
      console.log("[gmail:getMessage] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:getCachedLabelIds", (params: unknown) => {
    const p = params as Record<string, unknown>;
    const accountId = assertString(p?.accountId, "accountId");
    const messageId = assertString(p?.messageId, "messageId");
    const current = findProvider(accountId)?.currentMessageId?.(accountId, messageId) ?? messageId;
    const labels = mailStore.getMessageLabelIds(accountId, current);
    if (labels) return labels;
    if (
      mailStore.wasMessageDeleted(accountId, current) ||
      (current !== messageId && mailStore.wasMessageDeleted(accountId, messageId))
    ) {
      return [];
    }
    return null;
  });

  handle("gmail:getWebLink", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    const accountId = assertString(p?.accountId, "accountId");
    const threadId = assertString(p?.threadId, "threadId");
    const messageId = assertString(p?.messageId, "messageId");
    return (await providerFor(accountId).webLink?.(accountId, threadId, messageId)) ?? null;
  });

  handle("gmail:modifyMessage", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:modifyMessage]", {
      accountId: p?.accountId,
      messageId: p?.messageId,
    });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const messageId = assertString(p?.messageId, "messageId");
      const addLabelIds = asStringArray(p?.addLabelIds);
      const removeLabelIds = asStringArray(p?.removeLabelIds);
      const flagsOnly = [...(addLabelIds ?? []), ...(removeLabelIds ?? [])].every((id) =>
        ["UNREAD", "STARRED"].includes(id),
      );
      const ids = copiesOf(accountId, messageId, !flagsOnly);
      return await settleLabelWrite(
        "gmail:modifyMessage",
        accountId,
        ids,
        addLabelIds ?? [],
        removeLabelIds ?? [],
        () =>
          Promise.all(
            ids.map((id) =>
              providerFor(accountId)
                .modifyMessage(accountId, id, { addLabelIds, removeLabelIds })
                .catch((err: unknown) => forgetIfGone(accountId, id, err)),
            ),
          ),
      );
    } catch (err) {
      console.log("[gmail:modifyMessage] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:trashMessage", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:trashMessage]", { accountId: p?.accountId, messageId: p?.messageId });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const messageId = assertString(p?.messageId, "messageId");
      const ids = copiesOf(accountId, messageId, true);
      return await settleLabelWrite("gmail:trashMessage", accountId, ids, ["TRASH"], [], () =>
        Promise.all(ids.map((id) => providerFor(accountId).trashMessage(accountId, id))).then(() =>
          refreshMetadata(accountId, ids),
        ),
      );
    } catch (err) {
      console.log("[gmail:trashMessage] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:getThread", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:getThread]", {
      accountId: p?.accountId,
      threadId: p?.threadId,
      hydrate: p?.hydrate === true || undefined,
    });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const threadId = assertString(p?.threadId, "threadId");
      const alias = asString(p?.alias)?.toLowerCase();
      const hydrate = p?.hydrate === true;
      const fullThread = p?.fullThread === true;
      const messageId = asString(p?.messageId);
      const readCached = (tid = threadId) =>
        providerKindOf(accountId) === "imap"
          ? mailStore.getThreadForReading(accountId, tid, alias)
          : mailStore.getThreadMessages(accountId, tid);

      const cached = readCached();
      const provider = hydrate ? providerFor(accountId) : null;
      const needsHydrate =
        hydrate &&
        (cached.length === 0 ||
          (messageId !== undefined && !cached.some((m) => m.id === messageId)) ||
          (fullThread && Boolean(provider?.getThread)));
      if (!needsHydrate || !provider) {
        if (hydrate && fullThread && provider && !provider.getThread) {
          mailSync.syncAccount(accountId, { force: true, trigger: "push" });
        }
        return cached;
      }

      const counted = mailStore.getSyncState(accountId).fullSyncDone;
      if (provider.getThread) {
        let details: MessageDetail[] | null;
        try {
          details = await provider.getThread(accountId, threadId);
        } catch (err) {
          if (provider.errorKind(err) === "notFound") {
            details = null;
          } else if (cached.length > 0) {
            mailSync.syncAccount(accountId, { force: true, trigger: "push" });
            return cached;
          } else {
            throw err;
          }
        }
        if (details === null) return [];
        if (details.length > 0) {
          mailStore.upsertMessageDetails(accountId, details, { counted });
          updateDockBadge();
          mailSync.syncAccount(accountId, { force: true, trigger: "push" });
        }
        return readCached();
      }

      if (messageId) {
        let detail: MessageDetail | null;
        try {
          detail = await provider.getMessage(accountId, messageId);
        } catch (err) {
          if (provider.errorKind(err) === "notFound") {
            detail = null;
          } else if (cached.length > 0) {
            mailSync.syncAccount(accountId, { force: true, trigger: "push" });
            return cached;
          } else {
            throw err;
          }
        }
        if (!detail) {
          mailSync.forgetMessage(accountId, messageId);
          return readCached();
        }
        mailStore.upsertMessageDetail(accountId, detail, { counted });
        updateDockBadge();
        mailSync.syncAccount(accountId, { force: true, trigger: "push" });
        const targetThread = detail.threadId || detail.id;
        const resolved = targetThread !== threadId ? readCached(targetThread) : readCached();
        return resolved.length > 0 ? resolved : readCached();
      }

      mailSync.syncAccount(accountId, { force: true, trigger: "push" });
      return cached;
    } catch (err) {
      console.log("[gmail:getThread] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:modifyThread", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:modifyThread]", { accountId: p?.accountId, threadId: p?.threadId });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const threadId = assertString(p?.threadId, "threadId");
      const addLabelIds = asStringArray(p?.addLabelIds);
      const removeLabelIds = asStringArray(p?.removeLabelIds);
      const from = actedFrom(accountId, asString(p?.from));
      return await settleLabelWrite(
        "gmail:modifyThread",
        accountId,
        threadMessageIds(accountId, threadId, addLabelIds ?? [], removeLabelIds ?? [], from),
        addLabelIds ?? [],
        removeLabelIds ?? [],
        () =>
          providerFor(accountId).modifyThread(
            accountId,
            threadId,
            { addLabelIds, removeLabelIds },
            from,
          ),
        { thread: !from },
      );
    } catch (err) {
      console.log("[gmail:modifyThread] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:trashThread", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:trashThread]", { accountId: p?.accountId, threadId: p?.threadId });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const threadId = assertString(p?.threadId, "threadId");
      const from = actedFrom(accountId, asString(p?.from));
      const ids = threadMessageIds(accountId, threadId, ["TRASH"], [], from);
      return await settleLabelWrite("gmail:trashThread", accountId, ids, ["TRASH"], [], () =>
        providerFor(accountId)
          .trashThread(accountId, threadId, from)
          .then(() => refreshMetadata(accountId, ids)),
      );
    } catch (err) {
      console.log("[gmail:trashThread] error", { error: String(err) });
      throw err;
    }
  });

  // Delete in Drafts discards the conversation's drafts; the mail they answer stays.
  handle("gmail:discardThreadDrafts", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:discardThreadDrafts]", { accountId: p?.accountId, threadId: p?.threadId });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const threadId = assertString(p?.threadId, "threadId");
      const drafts = mailStore
        .getThreadMessages(accountId, threadId)
        .filter((m) => m.labelIds.includes("DRAFT") && !m.labelIds.includes("TRASH"));
      for (const m of drafts) {
        const draftId =
          mailStore.getDraftId(accountId, m.id) ??
          (await providerFor(accountId).findDraftId(accountId, m.id, threadId));
        if (!draftId) continue;
        await deleteComposerDraft(accountId, "", draftId);
        mailStore.deleteMessage(accountId, m.id);
      }
      return { ok: true as const };
    } catch (err) {
      console.log("[gmail:discardThreadDrafts] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:untrashThread", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:untrashThread]", { accountId: p?.accountId, threadId: p?.threadId });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const threadId = assertString(p?.threadId, "threadId");
      const ids = threadMessageIds(accountId, threadId, [], ["TRASH"], undefined);
      return await settleLabelWrite("gmail:untrashThread", accountId, ids, [], ["TRASH"], () =>
        providerFor(accountId)
          .untrashThread(accountId, threadId)
          .then((fresh) => {
            mailStore.upsertMessages(accountId, fresh, { counted: true });
            updateDockBadge();
          }),
      );
    } catch (err) {
      console.log("[gmail:untrashThread] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:untrashMessage", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:untrashMessage]", { accountId: p?.accountId, messageId: p?.messageId });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const messageId = assertString(p?.messageId, "messageId");
      const ids = copiesOf(accountId, messageId, true);
      return await settleLabelWrite("gmail:untrashMessage", accountId, ids, [], ["TRASH"], () =>
        Promise.all(ids.map((id) => providerFor(accountId).untrashMessage(accountId, id)))
          .then((copies) => copies.flat())
          .then((fresh) => {
            mailStore.upsertMessages(accountId, fresh, { counted: true });
            updateDockBadge();
          }),
      );
    } catch (err) {
      console.log("[gmail:untrashMessage] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:deleteThreadsForever", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    const threadIds = asStringArray(p?.threadIds) ?? [];
    console.log("[gmail:deleteThreadsForever]", {
      accountId: p?.accountId,
      count: threadIds.length,
    });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      // Only messages actually in Trash/Spam: a conversation is listed there if
      // ANY message is, and its other messages (a new Inbox reply, your Sent
      // replies) must survive — like Gmail's own "Delete forever".
      const messageIds: string[] = [];
      for (const threadId of threadIds) {
        for (const m of mailStore.getThreadMessages(accountId, threadId)) {
          if (m.labelIds.includes("TRASH") || m.labelIds.includes("SPAM")) messageIds.push(m.id);
        }
      }
      if (messageIds.length > 0) await providerFor(accountId).deleteForever(accountId, messageIds);
      for (const id of messageIds) mailStore.deleteMessage(accountId, id);
      updateDockBadge();
      return { ok: true as const };
    } catch (err) {
      console.log("[gmail:deleteThreadsForever] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:markLabelRead", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:markLabelRead]", { accountId: p?.accountId, labelId: p?.labelId });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const labelId = assertString(p?.labelId, "labelId");
      const ids = [
        ...new Set(
          mailStore
            .getUnreadIdsForLabel(accountId, labelId)
            .flatMap((id) => copiesOf(accountId, id, false)),
        ),
      ];
      if (ids.length === 0) return { ok: true as const, count: 0 };
      const result = await settleLabelWrite(
        "gmail:markLabelRead",
        accountId,
        ids,
        [],
        ["UNREAD"],
        () => providerFor(accountId).markRead(accountId, ids),
      );
      return { ...result, count: ids.length };
    } catch (err) {
      console.log("[gmail:markLabelRead] error", { error: String(err) });
      throw err;
    }
  });

  // Empty Junk / Empty Trash deletes what the server lists there, never cached
  // ids alone: mail restored elsewhere may not have synced yet. Big folders
  // outlast the IPC timeout, so it reports back as a task.
  handle("gmail:emptyFolder", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:emptyFolder]", { accountId: p?.accountId, labelId: p?.labelId });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const labelId = assertString(p?.labelId, "labelId");
      if (labelId !== "SPAM" && labelId !== "TRASH") {
        throw new Error("Only Junk and Trash can be emptied.");
      }
      return await runAsTask(asString(p?.taskId), async () => {
        const messageIds = await providerFor(accountId).emptyFolder(
          accountId,
          labelId,
          mailStore.getMessageIdsForLabel(accountId, labelId),
        );
        for (const id of messageIds) mailStore.deleteMessage(accountId, id);
        mailStore.recountLabels(accountId, [labelId]);
        updateDockBadge();
        console.log("[gmail:emptyFolder] done", { labelId, deleted: messageIds.length });
        return { deleted: messageIds.length };
      });
    } catch (err) {
      console.log("[gmail:emptyFolder] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:saveDraft", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:saveDraft]", {
      accountId: p?.accountId,
      draftId: p?.draftId ?? "(new)",
      threadId: p?.threadId,
    });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const sessionKey = asString(p?.sessionKey);
      const content = {
        from: asString(p?.from),
        to: asString(p?.to) ?? "",
        cc: asString(p?.cc),
        bcc: asString(p?.bcc),
        subject: asString(p?.subject) ?? "",
        body: asString(p?.body) ?? "",
        bodyHtml: asString(p?.bodyHtml),
        attachments: parseAttachments(p?.attachments),
      };
      const expectMessageId = asString(p?.expectMessageId);
      const save = async () => {
        const draftId =
          asString(p?.draftId) ?? sessionDraftId(draftSessionId(accountId, sessionKey));
        // Someone else (Hermes, Gmail web, a phone) may have edited this draft
        // since the composer last saw it: never overwrite that silently.
        const provider = providerFor(accountId);
        const expectRevision = asString(p?.expectRevision);
        const conflict = async () => {
          const messageId = await provider.getDraftVersion(accountId, draftId!);
          if (messageId === null) return { gone: true as const, draftId: draftId! };
          return {
            conflict: true as const,
            draftId: draftId!,
            messageId,
            revision: (await provider.getDraftRevision?.(accountId, draftId!)) ?? messageId,
          };
        };
        if (draftId && (expectMessageId || expectRevision)) {
          const current = await provider.getDraftVersion(accountId, draftId);
          if (current === null) return { gone: true as const, draftId };
          const revision = expectRevision
            ? ((await provider.getDraftRevision?.(accountId, draftId)) ?? current)
            : current;
          if (revision !== (expectRevision ?? expectMessageId)) return conflict();
        }
        const threadId = asString(p?.threadId);
        const answered = threadId
          ? mailStore
              .getThreadMessages(accountId, threadId)
              .findLast((m) => !m.labelIds.includes("DRAFT"))
          : undefined;
        let res: Awaited<ReturnType<typeof provider.saveDraft>>;
        try {
          res = await provider.saveDraft(accountId, {
            ...content,
            ...(answered ? await replyHeaders(accountId, answered.id) : {}),
            draftId,
            expectRevision,
            threadId,
          });
        } catch (error) {
          if (error instanceof DraftChanged && draftId) return conflict();
          throw error;
        }
        rememberSessionDraft(draftSessionId(accountId, sessionKey), res.draftId);
        rememberSaved(res.draftId, await draftFingerprint(content), res.messageId);
        await mirrorDraft(accountId, res, content);
        return {
          draftId: res.draftId,
          messageId: res.messageId,
          threadId: res.threadId,
          revision: res.revision,
        };
      };
      return await queueDraftSave(draftSessionId(accountId, sessionKey), save);
    } catch (err) {
      console.log("[gmail:saveDraft] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:getDraftVersion", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const draftId = assertString(p?.draftId, "draftId");
      const provider = providerFor(accountId);
      const messageId = await provider.getDraftVersion(accountId, draftId);
      return {
        messageId,
        revision: messageId
          ? ((await provider.getDraftRevision?.(accountId, draftId)) ?? messageId)
          : null,
      };
    } catch (err) {
      console.log("[gmail:getDraftVersion] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:loadDraftVersion", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:loadDraftVersion]", { draftId: p?.draftId, messageId: p?.messageId });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const draftId = assertString(p?.draftId, "draftId");
      const messageId = assertString(p?.messageId, "messageId");
      const detail = await providerFor(accountId).getMessage(accountId, messageId);
      mailStore.upsertMessageDetail(accountId, detail);
      mailStore.setDraftId(accountId, messageId, draftId);
      if (detail.threadId)
        mailStore.deleteOtherDraftsInThread(accountId, detail.threadId, messageId);
      return detail;
    } catch (err) {
      console.log("[gmail:loadDraftVersion] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:getDraftForMessage", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const messageId = assertString(p?.messageId, "messageId");
      const threadId = asString(p?.threadId);
      const known = mailStore.getDraftId(accountId, messageId, threadId);
      if (known) return { draftId: known };
      const draftId = await providerFor(accountId).findDraftId(accountId, messageId, threadId);
      if (draftId) mailStore.setDraftId(accountId, messageId, draftId);
      console.log("[gmail:getDraftForMessage]", { accountId, messageId, found: draftId != null });
      // A draft row whose draft can't be told apart: never save over a guess, or as a copy.
      if (!draftId && mailStore.getMessageLabelIds(accountId, messageId)?.includes("DRAFT")) {
        return { draftId, gone: true as const };
      }
      return { draftId };
    } catch (err) {
      console.log("[gmail:getDraftForMessage] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:deleteDraft", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:deleteDraft]", { accountId: p?.accountId, draftId: p?.draftId });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      // By id, or by composer session (its first save's reply may never have
      // reached the renderer). Waits for that session's queued saves first.
      const sessionId = draftSessionId(accountId, asString(p?.sessionKey));
      await deleteComposerDraft(accountId, sessionId, asString(p?.draftId));
      return { ok: true as const };
    } catch (err) {
      console.log("[gmail:deleteDraft] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:sendMessage", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:sendMessage]", {
      accountId: p?.accountId,
      to: p?.to,
      subject: p?.subject,
      threadId: p?.threadId,
      attachments: Array.isArray(p?.attachments) ? p.attachments.length : 0,
    });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const to = assertString(p?.to, "to");
      const subject = asString(p?.subject) ?? "";
      const body = asString(p?.body) ?? "";
      const threadId = asString(p?.threadId);
      const replyToMessageId = asString(p?.replyToMessageId);
      const attachments = parseAttachments(p?.attachments);

      const totalBytes = (attachments ?? []).reduce(
        (sum, a) => sum + Math.floor((a.base64.length * 3) / 4),
        0,
      );
      if (totalBytes > MAX_ATTACHMENT_TOTAL_BYTES) {
        throw new Error("Attachments can total at most 25 MB.");
      }

      const { inReplyTo, references } = replyToMessageId
        ? await replyHeaders(accountId, replyToMessageId)
        : {};

      const message = {
        from: asString(p?.from),
        to,
        cc: asString(p?.cc),
        bcc: asString(p?.bcc),
        subject,
        body,
        bodyHtml: asString(p?.bodyHtml),
        attachments,
      };
      const mail = { ...message, threadId, inReplyTo, references };
      const sessionId = draftSessionId(accountId, asString(p?.sessionKey));
      const askedDraft = asString(p?.draftId);
      const provider = providerFor(accountId);
      if (p?.scheduledAt !== undefined) {
        if (!(await getAccount(accountId))) throw new Error("Mailbox no longer exists.");
        const dueAt = futureTime(p.scheduledAt);
        const draftId = provider.scheduleSend
          ? await finalDraft(accountId, sessionId, askedDraft, message, threadId)
          : undefined;
        let held: boolean;
        try {
          held = await scheduleSend(accountId, mail, dueAt, draftId);
        } catch (error) {
          if (!(error instanceof SendUncertain)) throw error;
          holdForReview(accountId, mail, error.draftId ?? draftId ?? askedDraft);
          return { ok: true as const, uncertain: true };
        }
        if (held && draftId) {
          await takeSessionDraft(sessionId);
          forgetSaved(draftId);
        } else {
          await deleteComposerDraft(accountId, sessionId, askedDraft).catch(logDraftLeft);
        }
        return { ok: true as const };
      }
      let draftId: string | undefined;
      let draftGone = false;
      const sending = (async () => {
        draftId = await finalDraft(accountId, sessionId, askedDraft, message, threadId);
        if (draftId) {
          try {
            const result = await provider.sendDraft(accountId, draftId, mail);
            await takeSessionDraft(sessionId);
            const saved = savedDraft(draftId);
            forgetSaved(draftId);
            if (saved?.messageId && saved.messageId !== result.messageId) {
              mailStore.deleteMessage(accountId, saved.messageId);
            }
            return result;
          } catch (error) {
            // Only a draft that was never there (not one that just went) is sent directly.
            if (provider.errorKind(error) !== "notFound") throw error;
            const left = await provider.getDraftVersion(accountId, draftId).catch(() => draftId);
            if (left !== null) throw error;
            draftGone = true;
            console.log("[gmail:sendMessage] draft gone; sending directly", { draftId });
          }
        }
        const result = await provider.send(accountId, mail);
        if (!draftGone) {
          await deleteComposerDraft(accountId, sessionId, draftId ?? askedDraft).catch(
            logDraftLeft,
          );
        }
        return result;
      })();
      // Uploads (attachments, rate limits) can outlast the renderer's 5s IPC
      // timeout, which used to report a false failure and invite a duplicate
      // send. Past the budget the composer closes as sent, and what happens
      // next arrives as `gmail:send-failed`. `settled` never rejects.
      const settled = sending.then(
        async (result) => {
          // Mirror the sent message so it shows in Sent and its conversation
          // before the next sync. Best effort: the mail has already gone out.
          if (result.messageId) {
            try {
              mailStore.upsertMessages(
                accountId,
                await provider.getSummaries(accountId, [result.messageId]),
                { counted: true },
              );
            } catch (mirrorErr) {
              console.log("[gmail:sendMessage] sent; local mirror failed", {
                error: String(mirrorErr),
              });
            }
          }
          return { error: null, uncertain: false };
        },
        async (error: unknown) => {
          console.log("[gmail:sendMessage] send failed", { error: String(error) });
          if (error instanceof SendUncertain) {
            try {
              holdForReview(
                accountId,
                mail,
                error.draftId ??
                  (draftGone ? undefined : (draftId ?? askedDraft ?? sessionDraftId(sessionId))),
              );
            } catch (holdErr) {
              console.log("[gmail:sendMessage] couldn't keep it for review", {
                error: String(holdErr),
              });
            }
            return { error: null, uncertain: true };
          }
          return { error, uncertain: false, savedToDrafts: await keptAsDraft() };
        },
      );
      // Every failure leaves one draft: the composer's (with what was sent, when its final save
      // failed and this one works), or else a copy.
      const keptAsDraft = async () => {
        const stale = draftGone ? undefined : (askedDraft ?? sessionDraftId(sessionId));
        if (draftId && !draftGone) return true;
        try {
          await provider.saveDraft(accountId, { ...mail, draftId: stale });
          return true;
        } catch (draftErr) {
          console.log("[gmail:sendMessage] could not save a draft copy", {
            error: String(draftErr),
          });
          return stale !== undefined;
        }
      };
      const outcome = await Promise.race([settled, sleep(IPC_WRITE_BUDGET_MS).then(() => null)]);
      if (outcome?.error) throw outcome.error;
      if (outcome === null) {
        finishInBackground(
          settled.then((late) => {
            if (late.error || late.uncertain) {
              broadcast("gmail:send-failed", {
                subject,
                reason: late.error instanceof Error ? late.error.message : undefined,
                uncertain: late.uncertain,
                savedToDrafts: "savedToDrafts" in late ? late.savedToDrafts : undefined,
              });
            }
          }),
        );
      }
      return { ok: true as const, pending: outcome === null, uncertain: outcome?.uncertain };
    } catch (err) {
      console.log("[gmail:sendMessage] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:pickAttachments", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:pickAttachments]", { existingBytes: p?.existingBytes });
    try {
      const existingBytes = asNumber(p?.existingBytes) ?? 0;
      return await runAsTask(asString(p?.taskId), () => pickComposeAttachments(existingBytes));
    } catch (err) {
      console.log("[gmail:pickAttachments] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:getAttachmentData", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:getAttachmentData]", {
      accountId: p?.accountId,
      messageId: p?.messageId,
      attachmentId: p?.attachmentId,
    });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const messageId = assertString(p?.messageId, "messageId");
      const attachmentId = assertString(p?.attachmentId, "attachmentId");
      return await runAsTask(asString(p?.taskId), () =>
        getAttachmentData(accountId, messageId, attachmentId),
      );
    } catch (err) {
      console.log("[gmail:getAttachmentData] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:openAttachment", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:openAttachment]", {
      accountId: p?.accountId,
      messageId: p?.messageId,
      filename: p?.filename,
    });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const messageId = assertString(p?.messageId, "messageId");
      const attachmentId = assertString(p?.attachmentId, "attachmentId");
      const filename = assertString(p?.filename, "filename");
      return await runAsTask(asString(p?.taskId), async () => {
        const bytes = await getAttachmentBytes(accountId, messageId, attachmentId);
        await openUserFile(filename, bytes);
        return { ok: true };
      });
    } catch (err) {
      console.log("[gmail:openAttachment] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:openComposeAttachment", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:openComposeAttachment]", { name: p?.name });
    try {
      const name = assertString(p?.name, "name");
      const base64 = assertString(p?.base64, "base64");
      await openUserFile(name, fromBase64(base64));
      return { ok: true };
    } catch (err) {
      console.log("[gmail:openComposeAttachment] error", { error: String(err) });
      throw err;
    }
  });

  // An image that won't load is the sender's server's doing: the mail shows without it.
  handle("gmail:proxyImage", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    try {
      const url = assertString(p?.url, "url");
      return await proxyRemoteImage(url);
    } catch (err) {
      console.log("[gmail:proxyImage] error", { error: String(err) });
      return { dataUrl: null };
    }
  });

  handle("gmail:suggestSendAs", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    const account = await getAccount(assertString(p?.accountId, "accountId"));
    if (!account || !keepsSendAsOnDevice(account)) return [];
    return suggestSendAs(
      [account.email, ...(account.sendAs ?? [])],
      mailStore.getAddressEvidence(account.id),
    );
  });

  handle("gmail:suggestContacts", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    try {
      const q = assertString(p?.q, "q");
      const limit = Math.min(Math.max(asNumber(p?.limit) ?? 8, 1), 20);
      return mailStore.suggestContacts(q, limit);
    } catch (err) {
      console.log("[gmail:suggestContacts] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:getAttachment", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:getAttachment]", {
      accountId: p?.accountId,
      messageId: p?.messageId,
      attachmentId: p?.attachmentId,
      filename: p?.filename,
    });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const messageId = assertString(p?.messageId, "messageId");
      const attachmentId = assertString(p?.attachmentId, "attachmentId");
      const filename = assertString(p?.filename, "filename");
      return await runAsTask(asString(p?.taskId), () =>
        saveAttachment(accountId, messageId, attachmentId, filename),
      );
    } catch (err) {
      console.log("[gmail:getAttachment] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:syncAccount", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[gmail:syncAccount]", { accountId: p?.accountId });
    try {
      const accountId = assertString(p?.accountId, "accountId");
      mailSync.syncAccount(accountId, { force: true });
      return mailSync.getSyncStatus(accountId);
    } catch (err) {
      console.log("[gmail:syncAccount] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:getSenderAvatar", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    try {
      const accountId = assertString(p?.accountId, "accountId");
      const email = assertString(p?.email, "email");
      const dataUrl = await getSenderAvatar(accountId, email);
      return { dataUrl };
    } catch (err) {
      console.log("[gmail:getSenderAvatar] error", { error: String(err) });
      throw err;
    }
  });

  handle("gmail:getSyncStatus", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    try {
      const accountId = assertString(p?.accountId, "accountId");
      return mailSync.getSyncStatus(accountId);
    } catch (err) {
      console.log("[gmail:getSyncStatus] error", { error: String(err) });
      throw err;
    }
  });
}

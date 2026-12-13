import { aliasMailboxesOf } from "@otter/extension-mail/client/alias-mailboxes";
import type { MailAccount } from "@otter/extension-mail/client/types";

export type PushMailTarget = {
  userId: string;
  email: string;
  alias?: string;
  thread?: string;
  message?: string;
  enriched: boolean;
};

export type LocalMailTarget = {
  accountId: string;
  messageId: string;
  alias?: string;
};

export type NotificationThreadError = "missing-account" | "signed-out" | "unavailable" | "failed";

export type NotificationThreadTarget = {
  account: string;
  label: string;
  thread?: string;
  message?: string;
  fullThread?: boolean;
  source: "notification";
  tap: string;
  error?: NotificationThreadError;
  errorMessage?: string;
};

export type NotificationTapInput = {
  id: string;
  isDefaultAction: boolean;
  fromInitial?: boolean;
  push: PushMailTarget | null;
  local: LocalMailTarget | null;
};

export type NotificationTapDeps = {
  userId: string | undefined;
  listAccounts: () => Promise<MailAccount[]>;
  getMessage: (accountId: string, messageId: string) => Promise<{ threadId: string } | null>;
  onAccountsLoaded?: (accounts: MailAccount[]) => void;
  clearLastResponse: () => void;
  setPlace: (account: string, label: string) => void;
  invalidateThread: (accountId: string, threadId: string) => void;
  openThread: (target: NotificationThreadTarget) => void;
  openInbox: () => void;
  onNoMailboxes?: () => void;
  onError?: (error: unknown) => void;
};

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function metadataMessageId(metadata: Record<string, unknown>): string | undefined {
  const raw = nonEmptyString(metadata.messageId);
  if (!raw) return undefined;
  if (metadata.provider === "imap") {
    if (/^\d+:\d+:.+/s.test(raw)) return raw;
    const uidValidity = metadata.uidValidity;
    const folder = nonEmptyString(metadata.folder);
    if (
      /^\d+$/.test(raw) &&
      typeof uidValidity === "number" &&
      Number.isFinite(uidValidity) &&
      folder
    ) {
      return `${uidValidity}:${raw}:${folder}`;
    }
    return undefined;
  }
  return raw;
}

export function parsePushMail(input: {
  data?: Record<string, unknown>;
  payload?: Record<string, unknown>;
}): PushMailTarget | null {
  const { data, payload } = input;
  const metadata = data?.otter ?? payload?.otter;
  if (metadata === null || typeof metadata !== "object") return null;
  const record = metadata as Record<string, unknown>;
  const { version, userId, email } = record;
  if ((version !== 1 && version !== 2) || typeof userId !== "string" || typeof email !== "string")
    return null;
  const mailbox = nonEmptyString(data?.mailbox ?? payload?.mailbox);
  const thread = nonEmptyString(data?.thread ?? payload?.thread);
  const enrichedMessage = nonEmptyString(data?.message ?? payload?.message);
  return {
    userId,
    email: email.toLowerCase(),
    alias: mailbox?.toLowerCase(),
    thread,
    message: enrichedMessage ?? metadataMessageId(record),
    enriched: enrichedMessage !== undefined,
  };
}

export function parseLocalMail(data?: Record<string, unknown>): LocalMailTarget | null {
  const open = data?.open;
  if (!open || typeof open !== "object") return null;
  const { accountId, messageId, mailbox } = open as Record<string, unknown>;
  return typeof accountId === "string" && typeof messageId === "string"
    ? {
        accountId,
        messageId,
        alias: nonEmptyString(mailbox)?.toLowerCase(),
      }
    : null;
}

function errorText(error: unknown): string | undefined {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  return undefined;
}

export function createNotificationTapController(deps: NotificationTapDeps) {
  let seq = 0;
  let disposed = false;
  let inFlightId: string | null = null;
  let initialClaimed: { id: string; token: number; failed: boolean } | null = null;
  let lastFailed: NotificationTapInput | null = null;

  const isCurrent = (token: number) => !disposed && token === seq;

  async function handle(
    input: NotificationTapInput,
    options?: { bypassInitialGuard?: boolean },
  ): Promise<boolean> {
    if (disposed || !input.isDefaultAction) return false;
    const { push, local } = input;
    if ((push && push.userId !== deps.userId) || (!push && !local)) return false;

    if (inFlightId === input.id) return false;
    if (!options?.bypassInitialGuard && !input.fromInitial && initialClaimed?.id === input.id) {
      const retryableFailure = initialClaimed.failed && initialClaimed.token === seq;
      initialClaimed = null;
      if (!retryableFailure) return false;
    }

    // Clear before async work so an effect re-run mid-await cannot replay this tap.
    deps.clearLastResponse();

    const token = ++seq;
    if (input.fromInitial) initialClaimed = { id: input.id, token, failed: false };
    const tap = String(token);
    inFlightId = input.id;
    lastFailed = null;
    let succeeded = false;

    try {
      let entries: MailAccount[];
      try {
        entries = await deps.listAccounts();
      } catch (err) {
        deps.onError?.(err);
        if (!isCurrent(token)) return false;
        lastFailed = { ...input, fromInitial: false };
        deps.openThread({
          account: "",
          label: "INBOX",
          source: "notification",
          tap,
          error: "failed",
          errorMessage: errorText(err),
        });
        return false;
      }
      if (!isCurrent(token)) return false;
      deps.onAccountsLoaded?.(entries);

      const next = entries.find(({ id, email }) =>
        push ? email.toLowerCase() === push.email : id === local?.accountId,
      );
      if (!next) {
        if (entries.length === 0 && deps.onNoMailboxes) {
          deps.onNoMailboxes();
          return false;
        }
        deps.openThread({
          account: "",
          label: "INBOX",
          source: "notification",
          tap,
          error: "missing-account",
        });
        return false;
      }
      if (next.signedOut) {
        deps.setPlace(next.id, "INBOX");
        deps.openThread({
          account: next.id,
          label: "INBOX",
          source: "notification",
          tap,
          error: "signed-out",
        });
        return false;
      }

      const wantedAlias = push?.alias ?? local?.alias;
      const alias = wantedAlias
        ? aliasMailboxesOf(next, entries).find(({ id }) => id === wantedAlias)
        : undefined;
      const account = alias?.id ?? next.id;
      const messageId = push?.message ?? local?.messageId;

      deps.setPlace(account, "INBOX");

      if (push?.thread) {
        deps.invalidateThread(next.id, push.thread);
        deps.openThread({
          account,
          label: "INBOX",
          thread: push.thread,
          message: messageId,
          source: "notification",
          tap,
        });
        succeeded = true;
        return true;
      }

      if (messageId) {
        // Replace any visible conversation immediately before awaiting network lookup.
        deps.openThread({
          account,
          label: "INBOX",
          message: messageId,
          source: "notification",
          tap,
        });
        let detail: { threadId: string } | null;
        try {
          detail = await deps.getMessage(next.id, messageId);
        } catch (err) {
          deps.onError?.(err);
          if (!isCurrent(token)) return false;
          lastFailed = { ...input, fromInitial: false };
          deps.openThread({
            account,
            label: "INBOX",
            message: messageId,
            source: "notification",
            tap,
            error: "failed",
            errorMessage: errorText(err),
          });
          return false;
        }
        if (!isCurrent(token)) return false;
        if (!detail?.threadId) {
          deps.openThread({
            account,
            label: "INBOX",
            message: messageId,
            source: "notification",
            tap,
            error: "unavailable",
          });
          return false;
        }
        deps.invalidateThread(next.id, detail.threadId);
        deps.openThread({
          account,
          label: "INBOX",
          thread: detail.threadId,
          message: messageId,
          fullThread: true,
          source: "notification",
          tap,
        });
        succeeded = true;
        return true;
      }

      deps.openInbox();
      succeeded = true;
      return true;
    } finally {
      if (inFlightId === input.id) inFlightId = null;
      if (!succeeded && initialClaimed?.token === token) initialClaimed.failed = true;
    }
  }

  function retry(): Promise<boolean> {
    if (disposed || !lastFailed) return Promise.resolve(false);
    return handle(lastFailed, { bypassInitialGuard: true });
  }

  function dispose() {
    disposed = true;
    lastFailed = null;
  }

  return {
    handle: (input: NotificationTapInput) => handle(input),
    retry,
    dispose,
  };
}

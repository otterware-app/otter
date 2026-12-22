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

type Attempt<T> = { ok: true; value: T } | { ok: false; error: unknown };

const isOwnedBy =
  ({ push, local }: NotificationTapInput) =>
  ({ id, email }: MailAccount) =>
    push ? email.toLowerCase() === push.email : id === local?.accountId;

const messageIdOf = ({ push, local }: NotificationTapInput) => push?.message ?? local?.messageId;

function aliasMailboxId(
  { push, local }: NotificationTapInput,
  owner: MailAccount,
  accounts: MailAccount[],
): string | undefined {
  const wanted = push?.alias ?? local?.alias;
  if (!wanted) return undefined;
  return aliasMailboxesOf(owner, accounts).find(({ id }) => id === wanted)?.id;
}

export function createNotificationTapController(deps: NotificationTapDeps) {
  let seq = 0;
  let disposed = false;
  let inFlightId: string | null = null;
  let initialClaimed: { id: string; token: number; failed: boolean } | null = null;
  let lastFailed: NotificationTapInput | null = null;

  const isCurrent = (token: number) => !disposed && token === seq;

  const opensForThisUser = ({ isDefaultAction, push, local }: NotificationTapInput) =>
    isDefaultAction && (push ? push.userId === deps.userId : !!local);

  function isReplayOfInitialTap({ id, fromInitial }: NotificationTapInput): boolean {
    if (fromInitial || initialClaimed?.id !== id) return false;
    const retryableFailure = initialClaimed.failed && initialClaimed.token === seq;
    initialClaimed = null;
    return !retryableFailure;
  }

  async function attempt<T>(load: () => Promise<T>): Promise<Attempt<T>> {
    try {
      return { ok: true, value: await load() };
    } catch (error) {
      deps.onError?.(error);
      return { ok: false, error };
    }
  }

  async function openTapped(input: NotificationTapInput, token: number): Promise<boolean> {
    const { push } = input;

    const show = (target: Partial<NotificationThreadTarget>) =>
      deps.openThread({
        account: "",
        label: "INBOX",
        source: "notification",
        tap: String(token),
        ...target,
      });
    const showRetryable = (error: unknown, target: Partial<NotificationThreadTarget> = {}) => {
      lastFailed = { ...input, fromInitial: false };
      show({ ...target, error: "failed", errorMessage: errorText(error) });
      return false;
    };

    async function openMessage(ownerId: string, account: string, message: string) {
      show({ account, message });
      const lookup = await attempt(() => deps.getMessage(ownerId, message));
      if (!isCurrent(token)) return false;
      if (!lookup.ok) return showRetryable(lookup.error, { account, message });
      const thread = lookup.value?.threadId;
      if (!thread) {
        show({ account, message, error: "unavailable" });
        return false;
      }
      deps.invalidateThread(ownerId, thread);
      show({ account, thread, message, fullThread: true });
      return true;
    }

    const listed = await attempt(() => deps.listAccounts());
    if (!isCurrent(token)) return false;
    if (!listed.ok) return showRetryable(listed.error);
    const accounts = listed.value;
    deps.onAccountsLoaded?.(accounts);

    const owner = accounts.find(isOwnedBy(input));
    if (!owner) {
      if (accounts.length === 0 && deps.onNoMailboxes) deps.onNoMailboxes();
      else show({ error: "missing-account" });
      return false;
    }
    if (owner.signedOut) {
      deps.setPlace(owner.id, "INBOX");
      show({ account: owner.id, error: "signed-out" });
      return false;
    }

    const account = aliasMailboxId(input, owner, accounts) ?? owner.id;
    const message = messageIdOf(input);
    deps.setPlace(account, "INBOX");
    if (push?.thread) {
      deps.invalidateThread(owner.id, push.thread);
      show({ account, thread: push.thread, message });
      return true;
    }
    if (message) return openMessage(owner.id, account, message);
    deps.openInbox();
    return true;
  }

  async function handle(input: NotificationTapInput, isRetry: boolean): Promise<boolean> {
    if (disposed || !opensForThisUser(input)) return false;
    if (inFlightId === input.id) return false;
    if (!isRetry && isReplayOfInitialTap(input)) return false;

    deps.clearLastResponse();

    const token = ++seq;
    if (input.fromInitial) initialClaimed = { id: input.id, token, failed: false };
    inFlightId = input.id;
    lastFailed = null;
    let succeeded = false;
    try {
      succeeded = await openTapped(input, token);
      return succeeded;
    } finally {
      if (inFlightId === input.id) inFlightId = null;
      if (!succeeded && initialClaimed?.token === token) initialClaimed.failed = true;
    }
  }

  function retry(): Promise<boolean> {
    if (disposed || !lastFailed) return Promise.resolve(false);
    return handle(lastFailed, true);
  }

  function dispose() {
    disposed = true;
    lastFailed = null;
  }

  return {
    handle: (input: NotificationTapInput) => handle(input, false),
    retry,
    dispose,
  };
}

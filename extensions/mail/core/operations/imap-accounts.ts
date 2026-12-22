import * as Effect from "effect/Effect";
import { attempt, evaluate, type Operations } from "@otter/runtime/effects";
import type { MailOperations } from "@otter/contracts/mail-operations";
import {
  IMAP_CAPABILITIES,
  imapMailboxKey,
  type ImapSettings,
  type MailServer,
} from "@otter/contracts/mail";
import { broadcast } from "@otter/runtime/events";
import { MailProtocolError, connectImap, connectSmtp } from "../protocols/index.ts";
import { capabilitiesOf } from "../providers/index.ts";
import * as accountStore from "@otter/runtime/connections/account-store";
import {
  appPasswordUrl,
  discoverImap,
  mxHosts,
  servesImap,
} from "@otter/runtime/connections/imap-discovery";
import {
  retireImapSession,
  saveImapLogin,
  setImapPassword,
} from "@otter/runtime/connections/imap-passwords";
import { accountAdded, recordOf } from "@otter/runtime/connections/linked-accounts";
import * as mailSync from "../sync/mail-sync.ts";
import { resetImapConnection } from "../providers/imap/index.ts";
import { forgetLiveCursors } from "../sync/live-paging.ts";
import { markMailboxSchedulesForReview } from "../sync/mail-schedule.ts";
import { removeAccountData } from "../storage/mail-store.ts";
import { pruneAttachmentCache } from "../storage/attachment-cache.ts";
import type { MailAccount } from "@otter/contracts/mail-model";

const VERIFY_TIMEOUT_MS = 20_000;

function describe(err: unknown, server: MailServer, settings: ImapSettings): string {
  const message = err instanceof Error ? err.message : String(err);
  if (!(err instanceof MailProtocolError)) return message;
  if (err.kind === "auth") {
    const appPasswords = appPasswordUrl(settings.imap.host);
    return appPasswords
      ? `${server.host} didn't accept the password for ${settings.username}. It needs an app password, which you can make at ${appPasswords}.`
      : `${server.host} didn't accept the password for ${settings.username}. Check it, or use an app password if your provider has two-step verification.`;
  }
  if (err.kind === "network" || err.kind === "timeout") {
    return /couldn't connect|couldn't reach/i.test(message)
      ? message
      : `Couldn't reach ${server.host} on port ${server.port}: ${message}`;
  }
  return `${server.host} (port ${server.port}): ${message}`;
}

async function certificateHint(message: string, host: string, email: string): Promise<string> {
  if (!/certificate/i.test(message)) return message;
  const domain = email.split("@")[1]?.toLowerCase();
  const [mx] = domain ? await mxHosts(domain) : [];
  if (!mx || mx === host || !(await servesImap(mx))) return message;
  return `${message}. Your domain's mail server is ${mx}: use that as the server name, for incoming and outgoing mail.`;
}

export async function verifyLogin(
  settings: ImapSettings,
  password: string,
  email?: string,
  assertActive?: () => void,
): Promise<void> {
  const auth = { user: settings.username, pass: password };
  try {
    const imap = await connectImap({ ...settings.imap, auth, timeoutMs: VERIFY_TIMEOUT_MS });
    await imap.logout();
  } catch (err) {
    assertActive?.();
    const message = describe(err, settings.imap, settings);
    throw new Error(email ? await certificateHint(message, settings.imap.host, email) : message, {
      cause: err,
    });
  }
  assertActive?.();
  try {
    const smtp = await connectSmtp({ ...settings.smtp, auth, timeoutMs: VERIFY_TIMEOUT_MS });
    await smtp.quit();
  } catch (err) {
    throw new Error(describe(err, settings.smtp, settings), { cause: err });
  }
}

const text = (value: unknown, name: string): string => {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} is required.`);
  return value.trim();
};

function server(value: unknown, name: string): MailServer {
  const raw = (value ?? {}) as Partial<MailServer>;
  const port = Number(raw.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error(`${name} port is invalid.`);
  if (raw.security !== "tls" && raw.security !== "starttls") {
    throw new Error(`${name} security must be "tls" or "starttls".`);
  }
  return { host: text(raw.host, `${name} host`).toLowerCase(), port, security: raw.security };
}

function settings(value: unknown): ImapSettings {
  const raw = (value ?? {}) as Partial<ImapSettings>;
  return {
    username: text(raw.username, "Username"),
    imap: server(raw.imap, "IMAP"),
    smtp: server(raw.smtp, "SMTP"),
  };
}

const withCapabilities = (account: MailAccount) => ({
  ...account,
  capabilities: capabilitiesOf(account) ?? IMAP_CAPABILITIES,
});

function imapLogin(id: string) {
  const initiator = accountStore.captureMailbox();
  let owner = accountStore.captureMailbox(id);
  const assertActive = () => {
    initiator.assertActive();
    owner.assertActive();
  };

  function retire() {
    assertActive();
    const closing = retireImapSession(id, () => mailSync.forgetAccount(id));
    owner = accountStore.captureMailbox(id);
    return closing;
  }

  async function detach(previous: ImapSettings) {
    const closing = retire();
    try {
      forgetLiveCursors(id);
      markMailboxSchedulesForReview(id, previous);
    } finally {
      await Promise.all([closing, resetImapConnection(id)]);
    }
    assertActive();
    removeAccountData(id, { keepDeliveries: true });
  }

  async function finish() {
    // Also detach work that arrived while the device files were changing.
    if (!owner.current()) return;
    await retire();
    if (!owner.current()) return;
    broadcast("gmail:schedule-changed");
    broadcast("gmail:mail-changed");
    await Effect.runPromise(pruneAttachmentCache);
  }

  function save(account: MailAccount, password: string, previous: ImapSettings | undefined) {
    return accountStore.commitAuthorization(id, assertActive, async () => {
      const write = () => saveImapLogin(account, password, previous, assertActive);
      if (!previous || !account.imap || imapMailboxKey(previous) === imapMailboxKey(account.imap))
        return write();
      if (accountStore.imapSettingsOf(id) !== previous)
        throw new Error("The mailbox settings changed.");

      // Provider UIDs, drafts and attachment ids can all collide on the other server.
      return accountStore.reconfigureMailbox(id, async () => {
        try {
          await detach(previous);
          return await write();
        } finally {
          await finish();
        }
      });
    });
  }
  return { save, assertActive };
}

export const addImapAccount = Effect.fn("Mail.addImap")(function* (params: unknown) {
  const p = (params ?? {}) as Record<string, unknown>;
  const email = yield* evaluate(() => text(p.email, "Email"));
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    return yield* Effect.fail(new Error(`${email} isn't an email address.`));
  const password = typeof p.password === "string" ? p.password : "";
  if (!password) return yield* Effect.fail(new Error("Password is required."));
  const imap = yield* evaluate(() => settings(p.imap));
  const id = email.toLowerCase();
  yield* evaluate(() => accountStore.assertMailboxActive(id));
  const owner = imapLogin(id);
  const existing = yield* attempt(() => accountStore.getAccount(id));
  yield* evaluate(owner.assertActive);
  if (existing && existing.provider !== "imap")
    return yield* Effect.fail(new Error(`${email} is already added.`));

  yield* attempt(() => verifyLogin(imap, password, email, owner.assertActive));
  yield* evaluate(owner.assertActive);
  const name = typeof p.name === "string" && p.name.trim() ? p.name.trim() : email;
  const kept = recordOf(email);
  const account: MailAccount = {
    ...existing,
    id,
    email,
    name,
    provider: "imap",
    imap,
    signature: existing?.signature ?? kept?.signature,
    sendAs: existing?.sendAs ?? kept?.sendAs,
    aliasMailboxes: existing?.aliasMailboxes ?? kept?.aliasMailboxes,
  };
  const saved = yield* attempt(() => owner.save(account, password, existing?.imap));
  yield* evaluate(owner.assertActive);
  yield* accountAdded(saved);
  yield* evaluate(owner.assertActive);
  mailSync.syncAccount(id, { force: true });
  broadcast("gmail:accounts-changed");
  return withCapabilities(saved);
});

export const signInImap = Effect.fn("Mail.signInImap")(function* (params: unknown) {
  const p = (params ?? {}) as Record<string, unknown>;
  const accountId = yield* evaluate(() => text(p.accountId, "accountId"));
  const password = typeof p.password === "string" ? p.password : "";
  if (!password) return yield* Effect.fail(new Error("Password is required."));
  yield* evaluate(() => accountStore.assertMailboxActive(accountId));
  const owner = accountStore.captureMailbox(accountId);
  const account = yield* attempt(() => accountStore.getAccount(accountId));
  yield* evaluate(owner.assertActive);
  if (!account?.imap || account.provider !== "imap") {
    return yield* Effect.fail(new Error(`${accountId} isn't an IMAP mailbox.`));
  }
  const imap = account.imap;
  const assertActive = () => {
    owner.assertActive();
    if (accountStore.imapSettingsOf(accountId) !== imap)
      throw new Error("The mailbox settings changed.");
  };
  yield* attempt(() => verifyLogin(imap, password, account.email, assertActive));
  yield* evaluate(assertActive);
  yield* attempt(() => setImapPassword(account.id, password, assertActive));
  yield* evaluate(assertActive);
  yield* accountAdded(account);
  yield* evaluate(assertActive);
  mailSync.syncAccount(account.id, { force: true });
  broadcast("gmail:accounts-changed");
});

export const imapAccountsOperations = {
  discoverImap: (params) =>
    attempt(() =>
      discoverImap(text((params as Record<string, unknown> | undefined)?.email, "Email")),
    ),

  addImapAccount,

  signInImap,
} satisfies Partial<Operations<MailOperations>>;

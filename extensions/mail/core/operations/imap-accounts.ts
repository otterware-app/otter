import { MailboxRejected } from "@otter/contracts/failures";
import { undisturbed } from "@otter/runtime/sql-client";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import * as Result from "effect/Result";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import { evaluate, type Operations } from "@otter/runtime/effects";
import type { MailOperations } from "@otter/contracts/mail-operations";
import {
  IMAP_CAPABILITIES,
  imapMailboxKey,
  type ImapSettings,
  type MailServer,
} from "@otter/contracts/mail";
import { broadcast } from "@otter/runtime/events";
import { isMailProtocolError } from "@otter/runtime/connections/protocol-errors";
import { connectImap, connectSmtp } from "../protocols/index.ts";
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
  if (!isMailProtocolError(err)) return message;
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

const certificateHint = Effect.fnUntraced(function* (
  message: string,
  host: string,
  email: string,
): Effect.fn.Return<string, Error> {
  if (!/certificate/i.test(message)) return message;
  const domain = email.split("@")[1]?.toLowerCase();
  const [mx] = domain ? yield* mxHosts(domain) : [];
  if (!mx || mx === host || !(yield* servesImap(mx))) return message;
  return `${message}. Your domain's mail server is ${mx}: use that as the server name, for incoming and outgoing mail.`;
});

export const verifyLogin = Effect.fnUntraced(function* (
  settings: ImapSettings,
  password: string,
  email?: string,
  assertActive?: () => void,
): Effect.fn.Return<void, Error> {
  const auth = { user: settings.username, pass: password };
  const imap = yield* Effect.result(
    connectImap({ ...settings.imap, auth, timeoutMs: VERIFY_TIMEOUT_MS }).pipe(
      Effect.flatMap((client) => client.logout()),
      Effect.scoped,
      Effect.uninterruptible,
    ),
  );
  yield* evaluate(() => assertActive?.());
  if (Result.isFailure(imap)) {
    const message = describe(imap.failure, settings.imap, settings);
    const hint = email ? yield* certificateHint(message, settings.imap.host, email) : message;
    return yield* Effect.fail(new Error(hint, { cause: imap.failure }));
  }
  yield* connectSmtp({ ...settings.smtp, auth, timeoutMs: VERIFY_TIMEOUT_MS }).pipe(
    Effect.flatMap((client) => client.quit()),
    Effect.scoped,
    Effect.uninterruptible,
    Effect.mapError((cause) => new Error(describe(cause, settings.smtp, settings), { cause })),
  );
});

const text = (value: unknown, name: string): string => {
  if (typeof value !== "string" || !value.trim())
    throw new MailboxRejected({ message: `${name} is required.`, reason: "invalid" });
  return value.trim();
};

const serverInput = S.Struct({
  port: S.optional(S.Unknown),
  host: S.optional(S.Unknown),
  security: S.optional(S.Unknown),
});
const readServerInput = S.decodeUnknownOption(serverInput);

const settingsInput = S.Struct({
  username: S.optional(S.Unknown),
  imap: S.optional(S.Unknown),
  smtp: S.optional(S.Unknown),
});
const readSettingsInput = S.decodeUnknownOption(settingsInput);

const loginInput = S.Struct({
  email: S.optional(S.Unknown),
  accountId: S.optional(S.Unknown),
  password: S.optional(S.Unknown),
  imap: S.optional(S.Unknown),
  name: S.optional(S.Unknown),
});
const readLoginInput = S.decodeUnknownOption(loginInput);

function server(value: unknown, name: string): MailServer {
  const raw = Option.getOrUndefined(readServerInput(value)) ?? {};
  const port = Number(raw.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error(`${name} port is invalid.`);
  if (raw.security !== "tls" && raw.security !== "starttls") {
    throw new Error(`${name} security must be "tls" or "starttls".`);
  }
  return { host: text(raw.host, `${name} host`).toLowerCase(), port, security: raw.security };
}

function settings(value: unknown): ImapSettings {
  const raw = Option.getOrUndefined(readSettingsInput(value)) ?? {};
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

  const retire = Effect.fnUntraced(function* () {
    yield* evaluate(assertActive);
    const closing = yield* retireImapSession(id, mailSync.forgetAccount(id));
    owner = accountStore.captureMailbox(id);
    return Fiber.join(closing);
  });

  const detach = Effect.fnUntraced(function* (previous: ImapSettings) {
    const closing = yield* retire();
    const marked = yield* Effect.result(
      undisturbed(
        Effect.gen(function* () {
          forgetLiveCursors(id);
          yield* markMailboxSchedulesForReview(id, previous);
        }),
      ),
    );
    yield* Effect.all([closing, resetImapConnection(id)], {
      concurrency: "unbounded",
    });
    if (Result.isFailure(marked)) return yield* Effect.fail(marked.failure);
    yield* undisturbed(
      Effect.gen(function* () {
        yield* evaluate(assertActive);
        yield* removeAccountData(id, { keepDeliveries: true });
      }),
    );
  });

  const finish = Effect.gen(function* () {
    if (!owner.current()) return;
    yield* Effect.flatten(retire());
    if (!owner.current()) return;
    broadcast("gmail:schedule-changed");
    broadcast("gmail:mail-changed");
    yield* pruneAttachmentCache;
  });

  function save(account: MailAccount, password: string, previous: ImapSettings | undefined) {
    return accountStore.commitAuthorization(
      id,
      assertActive,
      Effect.gen(function* () {
        const write = saveImapLogin(account, password, previous, assertActive);
        if (!previous || !account.imap || imapMailboxKey(previous) === imapMailboxKey(account.imap))
          return yield* write;
        if (accountStore.imapSettingsOf(id) !== previous)
          return yield* Effect.fail(new Error("The mailbox settings changed."));

        return yield* accountStore.reconfigureMailbox(
          id,
          Effect.gen(function* () {
            const saved = yield* Effect.exit(detach(previous).pipe(Effect.andThen(write)));
            yield* finish;
            return yield* saved;
          }),
        );
      }),
    );
  }
  return { save, assertActive };
}

export const addImapAccount = Effect.fn("Mail.addImap")(function* (params: unknown) {
  const p = Option.getOrUndefined(readLoginInput(params)) ?? {};
  const email = yield* evaluate(() => text(p.email, "Email"));
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    return yield* Effect.fail(
      new MailboxRejected({ message: `${email} isn't an email address.`, reason: "invalid" }),
    );
  const password = typeof p.password === "string" ? p.password : "";
  if (!password)
    return yield* Effect.fail(
      new MailboxRejected({ message: "Password is required.", reason: "invalid" }),
    );
  const imap = yield* evaluate(() => settings(p.imap));
  const id = email.toLowerCase();
  yield* evaluate(() => accountStore.assertMailboxActive(id));
  const owner = imapLogin(id);
  const existing = yield* accountStore.getAccount(id);
  yield* evaluate(owner.assertActive);
  if (existing && existing.provider !== "imap")
    return yield* Effect.fail(
      new MailboxRejected({ message: `${email} is already added.`, reason: "duplicate" }),
    );

  yield* verifyLogin(imap, password, email, owner.assertActive);
  yield* evaluate(owner.assertActive);
  const name = typeof p.name === "string" && p.name.trim() ? p.name.trim() : email;
  const kept = yield* recordOf(email);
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
  const saved = yield* owner.save(account, password, existing?.imap);
  yield* evaluate(owner.assertActive);
  yield* accountAdded(saved);
  yield* evaluate(owner.assertActive);
  yield* mailSync.syncAccount(id, { force: true });
  broadcast("gmail:accounts-changed");
  return yield* evaluate(() => withCapabilities(saved));
});

export const signInImap = Effect.fn("Mail.signInImap")(function* (params: unknown) {
  const p = Option.getOrUndefined(readLoginInput(params)) ?? {};
  const accountId = yield* evaluate(() => text(p.accountId, "accountId"));
  const password = typeof p.password === "string" ? p.password : "";
  if (!password)
    return yield* Effect.fail(
      new MailboxRejected({ message: "Password is required.", reason: "invalid" }),
    );
  yield* evaluate(() => accountStore.assertMailboxActive(accountId));
  const owner = accountStore.captureMailbox(accountId);
  const account = yield* accountStore.getAccount(accountId);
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
  yield* verifyLogin(imap, password, account.email, assertActive);
  yield* evaluate(assertActive);
  yield* setImapPassword(account.id, password, assertActive);
  yield* evaluate(assertActive);
  yield* accountAdded(account);
  yield* evaluate(assertActive);
  yield* mailSync.syncAccount(account.id, { force: true });
  broadcast("gmail:accounts-changed");
});

export const imapAccountsOperations = {
  discoverImap: (params) =>
    evaluate(() => text(Option.getOrUndefined(readLoginInput(params))?.email, "Email")).pipe(
      Effect.flatMap(discoverImap),
    ),

  addImapAccount,

  signInImap,
} satisfies Partial<Operations<MailOperations>>;

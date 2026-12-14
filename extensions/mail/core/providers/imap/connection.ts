import { backendCache } from "@otter/runtime/cache";
/**
 * Reaching an account's IMAP and SMTP servers. Each account keeps one command
 * connection, opened when first needed, reused while there's work and logged
 * out after two idle minutes or when the app comes back from sleep (IDLE has
 * its own, watch.ts). The protocol client runs one command at a time and the
 * selected folder is connection state, so whole operations (select, then
 * fetch) take turns here: the message the user opened first, then what they
 * just did, sync, and offline downloads.
 */

import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import type { ImapSettings } from "@otter/contracts";

import { mailActivity, requestSignal } from "../../activity.ts";
import { platform } from "@otter/runtime/platform";
import { raceAbort, throwIfAborted } from "@otter/runtime/pool";
import {
  connectImap,
  ImapClient,
  ImapError,
  MailProtocolError,
  type ImapOptions,
  type SelectedMailbox,
  type SmtpOptions,
} from "../../protocols/index.ts";
import {
  assertMailboxActive,
  captureMailbox,
  getAccount,
} from "@otter/runtime/connections/account-store";
import { noteSharedFolders } from "@otter/runtime/connections/account-view";
import { getImapPassword, setAsideImapPassword } from "@otter/runtime/connections/imap-passwords";
import { SyncCancelled, type Lane, type Opened } from "../provider.ts";
import { NeedsPassword } from "@otter/runtime/connections/protocol-errors";

const IDLE_CLOSE_MS = 2 * 60_000;

export type ImapAccess = { settings: ImapSettings; password: string; current(): boolean };

export const tier = backendCache(() => platform().asyncContext<Lane>());
const RANK = { opened: 0, user: 1, sync: 2, backfill: 3, prefetch: 4 } as const;

type Connection = {
  client: ImapClient | null;
  busy: boolean;
  command?: Promise<unknown>;
  closed: boolean;
  retire?: boolean;
  waiting: { rank: number; start: () => void; cancel: (error: Error) => void }[];
  idle?: Fiber.Fiber<void>;
};

const sockets = backendCache(() => ({
  connections: new Map<string, Connection>(),
  stopResume: undefined as (() => void) | undefined,
}));

export const failedServer = new WeakMap<object, { host: string; user: string }>();

export function noteSignInFailure(accountId: string, access: ImapAccess, err: unknown): void {
  if (access.current() && err instanceof MailProtocolError && err.kind === "auth") {
    setAsideImapPassword(accountId, access.password, err.message);
  }
}

export async function accessFor(accountId: string): Promise<ImapAccess> {
  assertMailboxActive(accountId);
  const owner = captureMailbox(accountId);
  const account = await getAccount(accountId);
  owner.assertActive();
  assertMailboxActive(accountId);
  if (!account?.imap) throw new Error(`${accountId} isn't an IMAP mailbox.`);
  const password = getImapPassword(accountId, account.imap);
  if (!password) throw new NeedsPassword(account.email);
  return {
    settings: account.imap,
    password,
    current: () => owner.current() && getImapPassword(accountId, account.imap) === password,
  };
}

export function imapOptions({ settings, password }: ImapAccess): ImapOptions {
  return {
    ...settings.imap,
    auth: { user: settings.username, pass: password },
    clientId: { name: "Otter", vendor: "Otterware" },
  };
}

export function smtpOptions({ settings, password }: ImapAccess): SmtpOptions {
  return { ...settings.smtp, auth: { user: settings.username, pass: password } };
}

export function tagFailure(err: unknown, host: string, user: string): unknown {
  if (err instanceof MailProtocolError && !failedServer.has(err)) {
    failedServer.set(err, { host, user });
  }
  return err;
}

export async function openImap(accountId: string, signal?: AbortSignal): Promise<ImapClient> {
  throwIfAborted(signal);
  const access = await accessFor(accountId);
  throwIfAborted(signal);
  let client: ImapClient | null = null;
  try {
    if (!access.current()) throw new SyncCancelled(accountId);
    const options = imapOptions(access);
    client = await connectImap(signal ? { ...options, signal } : options, signal);
    throwIfAborted(signal);
    if (!access.current()) throw new SyncCancelled(accountId);
    await raceAbort(client.enable(["CONDSTORE", "QRESYNC"], signal), signal, () => client?.close());
    throwIfAborted(signal);
    if (!access.current()) throw new SyncCancelled(accountId);
    noteSharedFolders(accountId, client.supportsNamespaces);
    return client;
  } catch (err) {
    client?.close();
    if (signal?.aborted) throw signal.reason ?? err;
    noteSignInFailure(accountId, access, err);
    throw tagFailure(err, access.settings.imap.host, access.settings.username);
  }
}

/** After the device slept, a kept connection's socket is likely dead: the next command opens a new one. */
function closeIdleConnections(connections: Map<string, Connection>): void {
  for (const connection of connections.values()) {
    if (connection.busy || !connection.client) continue;
    connection.idle?.interruptUnsafe();
    connection.client.close();
    connection.client = null;
  }
}

function connectionFor(accountId: string): Connection {
  const active = sockets();
  const { connections } = active;
  active.stopResume ??= platform().onResume(() => closeIdleConnections(connections));
  let connection = connections.get(accountId);
  if (!connection) {
    connection = { client: null, busy: false, waiting: [], closed: false };
    connections.set(accountId, connection);
  }
  return connection;
}

async function acquire(
  connection: Connection,
  opened: boolean,
  signal?: AbortSignal,
): Promise<void> {
  throwIfAborted(signal);
  if (!connection.busy) {
    connection.busy = true;
    return;
  }
  const rank = RANK[opened ? "opened" : (tier().get() ?? "user")];
  await new Promise<void>((resolve, reject) => {
    const entry = {
      rank,
      cancel(error: Error) {
        signal?.removeEventListener("abort", onAbort);
        reject(error);
      },
      start: () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      },
    };
    const onAbort = () => {
      const i = connection.waiting.indexOf(entry);
      if (i >= 0) connection.waiting.splice(i, 1);
      reject(signal?.reason ?? new Error("The request timed out."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const at = connection.waiting.findIndex((w) => w.rank > rank);
    connection.waiting.splice(at < 0 ? connection.waiting.length : at, 0, entry);
  });
}

function release(accountId: string, connection: Connection): void {
  if (connection.closed) return;
  const next = connection.waiting.shift();
  if (next) {
    next.start();
    return;
  }
  connection.busy = false;
  connection.idle?.interruptUnsafe();
  if (connection.retire) {
    void closeImap(accountId);
    return;
  }
  if (!connection.client) return;
  connection.idle = Effect.runFork(
    Effect.gen(function* () {
      yield* Effect.sleep(IDLE_CLOSE_MS);
      if (connection.busy || !connection.client) return;
      const client = connection.client;
      connection.client = null;
      yield* Effect.promise(() => client.logout());
    }),
  );
}

const isConnectionFailure = (err: unknown) =>
  err instanceof MailProtocolError && (err.kind === "network" || err.kind === "timeout");

/**
 * Runs `fn` on the account's command connection once it's this caller's
 * turn. A reused connection the server dropped meanwhile is reopened and
 * `fn` tried once more, unless `retry` is false (APPEND: never twice).
 */
export async function withImap<T>(
  accountId: string,
  fn: (client: ImapClient) => Promise<T>,
  opts: { retry?: boolean; opened?: Opened } = {},
): Promise<T> {
  const { opened } = opts;
  const signal =
    opened?.signal ?? (tier().get() ? requestSignal(mailActivity(accountId)) : undefined);
  throwIfAborted(signal);
  assertMailboxActive(accountId);
  const owner = captureMailbox(accountId);
  const connection = connectionFor(accountId);
  await acquire(connection, opened !== undefined, signal);
  connection.idle?.interruptUnsafe();
  const onAbort = () => {
    if (connection.client) {
      connection.client.close();
      connection.client = null;
    }
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  const assertActive = () => {
    throwIfAborted(signal);
    owner.assertActive();
    assertMailboxActive(accountId);
    if (connection.closed) throw new SyncCancelled(accountId);
  };
  const openWithSignal = async () => {
    assertActive();
    const opening = openImap(accountId, signal);
    const client = await raceAbort(opening, signal, () => {
      void opening.then(
        (c) => c.close(),
        () => {},
      );
    });
    try {
      assertActive();
    } catch (error) {
      client.close();
      throw error;
    }
    connection.client = client;
  };
  const execute = async () => {
    assertActive();
    if (!connection.client) throw new SyncCancelled(accountId);
    const command = fn(connection.client);
    connection.command = command;
    try {
      const result = await command;
      owner.assertActive();
      opened?.mark("read");
      return result;
    } finally {
      connection.command = undefined;
    }
  };
  try {
    assertActive();
    opened?.mark("queued");
    const reused = connection.client?.isOpen === true;
    if (!reused) await openWithSignal();
    opened?.mark("signedIn");
    try {
      return await execute();
    } catch (err) {
      if (!connection.client?.isOpen) connection.client = null;
      throwIfAborted(signal);
      if (!reused || opts.retry === false || !isConnectionFailure(err)) throw err;
      await openWithSignal();
      return await execute();
    }
  } catch (err) {
    if (connection.closed) throw new SyncCancelled(accountId);
    if (owner.current() && !signal?.aborted) {
      const access = await accessFor(accountId).catch(() => null);
      if (access) tagFailure(err, access.settings.imap.host, access.settings.username);
    }
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    release(accountId, connection);
  }
}

/** A folder was recreated (new UIDVALIDITY) while we worked in it: the next sync starts it over. */
export class FolderChanged extends Error {
  constructor(path: string) {
    super(`${path} changed on the server; syncing it again.`);
  }
}

export class FolderGone extends Error {
  constructor(path: string, options?: { cause?: unknown }) {
    super(`The folder ${path} is gone.`, options);
  }
}

/** Selects `path` unless it already is; with `uidValidity`, insists it's still that folder. */
export async function selectFolder(
  client: ImapClient,
  path: string,
  uidValidity?: number,
): Promise<SelectedMailbox> {
  let mailbox = client.mailbox;
  if (mailbox?.path !== path || mailbox.readOnly) {
    try {
      mailbox = await client.select(path);
    } catch (err) {
      if (err instanceof ImapError && err.status === "NO")
        throw new FolderGone(path, { cause: err });
      throw err;
    }
  }
  if (uidValidity !== undefined && mailbox.uidValidity !== uidValidity) {
    throw new FolderChanged(path);
  }
  return mailbox;
}

export const isMessageIdHeader = (value: string | null | undefined): value is string =>
  !!value && /^<[^<>\s]+>$/.test(value);

/**
 * The selected folder's messages whose Message-ID is exactly `header`, UIDs
 * ascending. SEARCH HEADER matches substrings, so its answers are checked.
 */
export async function findByMessageId(client: ImapClient, header: string): Promise<number[]> {
  if (!isMessageIdHeader(header)) return [];
  const found = await client.search({ messageId: header, deleted: false });
  if (found.length === 0) return [];
  const fetched = await client.fetch(found, { envelope: true });
  return fetched
    .filter((m) => m.envelope?.messageId?.trim() === header)
    .map((m) => m.uid)
    .sort((a, b) => a - b);
}

/** `withImap` with `path` selected (and still at `uidValidity`, when given). */
export function inFolder<T>(
  accountId: string,
  path: string,
  fn: (client: ImapClient, mailbox: SelectedMailbox) => Promise<T>,
  opts: { uidValidity?: number; retry?: boolean; opened?: Opened } = {},
): Promise<T> {
  return withImap(
    accountId,
    async (client) => fn(client, await selectFolder(client, path, opts.uidValidity)),
    opts,
  );
}

// Do not tear down the command socket under a write the server may have accepted.
export function suspendImap(accountId: string) {
  const connection = sockets().connections.get(accountId);
  if (!connection) return;
  if (connection.busy) connection.retire = true;
  else void closeImap(accountId);
}

export function suspendImapConnections() {
  for (const id of sockets().connections.keys()) suspendImap(id);
}

export async function closeImap(accountId: string): Promise<void> {
  const active = sockets();
  const { connections } = active;
  const connection = connections.get(accountId);
  if (!connection) return;
  connections.delete(accountId);
  connection.closed = true;
  connection.idle?.interruptUnsafe();
  for (const waiter of connection.waiting.splice(0)) waiter.cancel(new SyncCancelled(accountId));
  connection.client?.close();
  connection.client = null;
  if (connections.size === 0) {
    active.stopResume?.();
    active.stopResume = undefined;
  }
  // An accepted command can still be applying its result to SQLite as the socket closes.
  await connection.command?.catch(() => {});
}

export async function closeImapConnections(): Promise<void> {
  await Promise.all([...sockets().connections.keys()].map(closeImap));
}

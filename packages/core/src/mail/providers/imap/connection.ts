import { backendCache } from "../../../runtime/cache.ts";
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

import { platform } from "../../../runtime/platform.ts";
import { raceAbort, throwIfAborted } from "../../../runtime/pool.ts";
import {
  connectImap,
  ImapClient,
  ImapError,
  MailProtocolError,
  type ImapOptions,
  type SelectedMailbox,
  type SmtpOptions,
} from "../../protocols/index.ts";
import { getAccount } from "../../accounts/account-store.ts";
import { getImapPassword, setAsideImapPassword } from "../../accounts/imap-passwords.ts";
import { SyncCancelled, type Lane, type Opened } from "../provider.ts";
import { NeedsPassword } from "./sign-in-failure.ts";

const IDLE_CLOSE_MS = 2 * 60_000;

export type ImapAccess = { settings: ImapSettings; password: string };

export const tier = backendCache(() => platform().asyncContext<Lane>());
const RANK = { opened: 0, user: 1, sync: 2, backfill: 3, prefetch: 4 } as const;

type Connection = {
  client: ImapClient | null;
  busy: boolean;
  closed: boolean;
  waiting: { rank: number; start: () => void; cancel: (error: Error) => void }[];
  idle?: Fiber.Fiber<void>;
};

const connections = new Map<string, Connection>();
let stopResume: (() => void) | undefined;

export const failedServer = new WeakMap<object, { host: string; user: string }>();

export function noteSignInFailure(accountId: string, access: ImapAccess, err: unknown): void {
  if (err instanceof MailProtocolError && err.kind === "auth") {
    setAsideImapPassword(accountId, access.password, err.message);
  }
}

export async function accessFor(accountId: string): Promise<ImapAccess> {
  const account = await getAccount(accountId);
  if (!account?.imap) throw new Error(`${accountId} isn't an IMAP mailbox.`);
  const password = getImapPassword(accountId);
  if (!password) throw new NeedsPassword(account.email);
  return { settings: account.imap, password };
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
    const options = imapOptions(access);
    client = await connectImap(signal ? { ...options, signal } : options, signal);
    throwIfAborted(signal);
    await raceAbort(client.enable(["CONDSTORE", "QRESYNC"], signal), signal, () => client?.close());
    throwIfAborted(signal);
    return client;
  } catch (err) {
    client?.close();
    if (signal?.aborted) throw signal.reason ?? err;
    noteSignInFailure(accountId, access, err);
    throw tagFailure(err, access.settings.imap.host, access.settings.username);
  }
}

/** After the device slept, a kept connection's socket is likely dead: the next command opens a new one. */
function closeIdleConnections(): void {
  for (const connection of connections.values()) {
    if (connection.busy || !connection.client) continue;
    connection.idle?.interruptUnsafe();
    connection.client.close();
    connection.client = null;
  }
}

function connectionFor(accountId: string): Connection {
  stopResume ??= platform().onResume(closeIdleConnections);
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

function release(connection: Connection): void {
  if (connection.closed) return;
  const next = connection.waiting.shift();
  if (next) {
    next.start();
    return;
  }
  connection.busy = false;
  connection.idle?.interruptUnsafe();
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
  const signal = opened?.signal;
  throwIfAborted(signal);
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
  const openWithSignal = async () => {
    throwIfAborted(signal);
    if (connection.closed) throw new SyncCancelled(accountId);
    const opening = openImap(accountId, signal);
    const client = await raceAbort(opening, signal, () => {
      void opening.then(
        (c) => c.close(),
        () => {},
      );
    });
    if (connection.closed || signal?.aborted) {
      client.close();
      if (connection.closed) throw new SyncCancelled(accountId);
      throwIfAborted(signal);
    }
    return client;
  };
  try {
    if (connection.closed) throw new SyncCancelled(accountId);
    opened?.mark("queued");
    throwIfAborted(signal);
    const reused = connection.client?.isOpen === true;
    if (!reused) connection.client = await openWithSignal();
    opened?.mark("signedIn");
    try {
      const result = await fn(connection.client!);
      opened?.mark("read");
      return result;
    } catch (err) {
      if (!connection.client?.isOpen) connection.client = null;
      throwIfAborted(signal);
      if (!reused || opts.retry === false || !isConnectionFailure(err)) throw err;
      connection.client = await openWithSignal();
      const result = await fn(connection.client);
      opened?.mark("read");
      return result;
    }
  } catch (err) {
    if (connection.closed) throw new SyncCancelled(accountId);
    if (!signal?.aborted) {
      const access = await accessFor(accountId).catch(() => null);
      if (access) tagFailure(err, access.settings.imap.host, access.settings.username);
    }
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    release(connection);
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

export function closeImap(accountId: string): void {
  const connection = connections.get(accountId);
  if (!connection) return;
  connections.delete(accountId);
  connection.closed = true;
  connection.idle?.interruptUnsafe();
  for (const waiter of connection.waiting.splice(0)) waiter.cancel(new SyncCancelled(accountId));
  connection.client?.close();
  connection.client = null;
  if (connections.size === 0) {
    stopResume?.();
    stopResume = undefined;
  }
}

export function closeImapConnections(): void {
  for (const id of connections.keys()) closeImap(id);
}

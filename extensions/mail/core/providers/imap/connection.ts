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

import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import * as Result from "effect/Result";
import type { ImapSettings } from "@otter/contracts";

import { mailActivity, requestSignal } from "../../activity.ts";
import { attempt, evaluate } from "@otter/runtime/effects";
import { platform } from "@otter/runtime/platform";
import { raceAbort, throwIfAborted, unlessAborted } from "@otter/runtime/pool";
import { CurrentLane } from "@otter/runtime/connections/requests";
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
  /** Settles once the command under way has used its answer. */
  command?: Deferred.Deferred<void>;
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

const acquire = (accountId: string, connection: Connection, rank: number) =>
  Effect.suspend(() => {
    if (!connection.busy) {
      connection.busy = true;
      return Effect.void;
    }
    return Effect.callback<void, Error>((resume) => {
      let granted = false;
      const entry = {
        rank,
        cancel: (error: Error) => resume(Effect.fail(error)),
        start: () => {
          granted = true;
          resume(Effect.void);
        },
      };
      const at = connection.waiting.findIndex((w) => w.rank > rank);
      connection.waiting.splice(at < 0 ? connection.waiting.length : at, 0, entry);
      return Effect.sync(() => {
        const i = connection.waiting.indexOf(entry);
        if (i >= 0) connection.waiting.splice(i, 1);
        else if (granted) release(accountId, connection);
      });
    });
  });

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

type Use = { retry?: boolean; opened?: Opened };

/**
 * Runs `use` on the account's command connection once it's this caller's
 * turn. A reused connection the server dropped meanwhile is reopened and
 * `use` tried once more, unless `retry` is false (APPEND: never twice).
 */
export const useImap = Effect.fnUntraced(function* <A>(
  accountId: string,
  use: (client: ImapClient) => Effect.Effect<A, Error>,
  { retry = true, opened }: Use = {},
): Effect.fn.Return<A, Error> {
  const lane = yield* CurrentLane;
  const signal = opened?.signal ?? (lane ? requestSignal(mailActivity(accountId)) : undefined);
  yield* evaluate(() => {
    throwIfAborted(signal);
    assertMailboxActive(accountId);
  });
  const owner = captureMailbox(accountId);
  const connection = connectionFor(accountId);
  const drop = () => {
    connection.client?.close();
    connection.client = null;
  };
  const assertActive = evaluate(() => {
    throwIfAborted(signal);
    owner.assertActive();
    assertMailboxActive(accountId);
    if (connection.closed) throw new SyncCancelled(accountId);
  });

  const open = Effect.gen(function* () {
    yield* assertActive;
    const opening = openImap(accountId, signal);
    const closeOnceOpen = Effect.sync(() => {
      void opening.then(
        (late) => late.close(),
        () => {},
      );
    });
    const client = yield* unlessAborted(
      attempt(() => opening),
      signal,
    ).pipe(Effect.onError(() => closeOnceOpen));
    yield* assertActive.pipe(Effect.tapError(() => Effect.sync(() => client.close())));
    connection.client = client;
  });
  const run = Effect.gen(function* () {
    yield* assertActive;
    if (!connection.client) return yield* Effect.fail(new SyncCancelled(accountId));
    const command = Deferred.makeUnsafe<void>();
    connection.command = command;
    const result = yield* use(connection.client).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          connection.command = undefined;
          Deferred.doneUnsafe(command, Effect.void);
        }),
      ),
    );
    yield* evaluate(owner.assertActive);
    opened?.mark("read");
    return result;
  });
  const session = Effect.gen(function* () {
    yield* assertActive;
    opened?.mark("queued");
    const reused = connection.client?.isOpen === true;
    if (!reused) yield* open;
    opened?.mark("signedIn");
    const first = yield* Effect.result(run);
    if (Result.isSuccess(first)) return first.success;
    if (!connection.client?.isOpen) connection.client = null;
    yield* evaluate(() => throwIfAborted(signal));
    if (!reused || !retry || !isConnectionFailure(first.failure))
      return yield* Effect.fail(first.failure);
    yield* open;
    return yield* run;
  });
  const explain = Effect.fnUntraced(function* (error: Error) {
    if (connection.closed) return yield* Effect.fail(new SyncCancelled(accountId));
    if (owner.current() && !signal?.aborted) {
      const access = yield* attempt(() => accessFor(accountId)).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (access) tagFailure(error, access.settings.imap.host, access.settings.username);
    }
    return yield* Effect.fail(error);
  });
  // Closing the socket is what stops a command that was sent.
  const whileWanted = Effect.acquireUseRelease(
    Effect.sync(() => signal?.addEventListener("abort", drop, { once: true })),
    () => session,
    () => Effect.sync(() => signal?.removeEventListener("abort", drop)),
  ).pipe(
    Effect.onInterrupt(() => Effect.sync(drop)),
    Effect.catch(explain),
  );

  const rank = RANK[opened ? "opened" : (lane ?? "user")];
  return yield* Effect.uninterruptibleMask((restore) =>
    restore(unlessAborted(acquire(accountId, connection, rank), signal)).pipe(
      Effect.andThen(
        restore(
          Effect.suspend(() => {
            connection.idle?.interruptUnsafe();
            return whileWanted;
          }),
        ).pipe(Effect.ensuring(Effect.sync(() => release(accountId, connection)))),
      ),
    ),
  );
});

/** Runs what a Promise caller asked for in the lane `tier` put it in. */
export const inCallersLane = <A>(work: Effect.Effect<A, Error>) =>
  Effect.runPromise(Effect.provideService(work, CurrentLane, tier().get()));

export const withImap = <T>(
  accountId: string,
  fn: (client: ImapClient) => Promise<T>,
  opts?: Use,
): Promise<T> => inCallersLane(useImap(accountId, (client) => attempt(() => fn(client)), opts));

/** A folder was recreated (new UIDVALIDITY) while we worked in it: the next sync starts it over. */
export class FolderChanged extends Error {
  constructor(path: string) {
    super(`${path} changed on the server; syncing it again.`);
  }
}

export class FolderGone extends Data.TaggedError("FolderGone")<{ path: string; cause?: unknown }> {
  override get message() {
    return `The folder ${this.path} is gone.`;
  }
}

/** Selects `path` unless it already is; with `uidValidity`, insists it's still that folder. */
export const selectFolder = Effect.fnUntraced(function* (
  client: ImapClient,
  path: string,
  uidValidity?: number,
): Effect.fn.Return<SelectedMailbox, Error | FolderGone> {
  const selected = client.mailbox;
  const mailbox =
    selected?.path === path && !selected.readOnly
      ? selected
      : yield* attempt(() => client.select(path)).pipe(
          Effect.mapError((error) =>
            error instanceof ImapError && error.status === "NO"
              ? new FolderGone({ path, cause: error })
              : error,
          ),
        );
  if (uidValidity !== undefined && mailbox.uidValidity !== uidValidity)
    return yield* Effect.fail(new FolderChanged(path));
  return mailbox;
});

export const isMessageIdHeader = (value: string | null | undefined): value is string =>
  !!value && /^<[^<>\s]+>$/.test(value);

/**
 * The selected folder's messages whose Message-ID is exactly `header`, UIDs
 * ascending. SEARCH HEADER matches substrings, so its answers are checked.
 */
export const findByMessageId = Effect.fnUntraced(function* (client: ImapClient, header: string) {
  if (!isMessageIdHeader(header)) return [];
  const found = yield* attempt(() => client.search({ messageId: header, deleted: false }));
  if (found.length === 0) return [];
  const fetched = yield* attempt(() => client.fetch(found, { envelope: true }));
  return fetched
    .filter((m) => m.envelope?.messageId?.trim() === header)
    .map((m) => m.uid)
    .sort((a, b) => a - b);
});

/** `withImap` with `path` selected (and still at `uidValidity`, when given). */
export function inFolder<T>(
  accountId: string,
  path: string,
  fn: (client: ImapClient, mailbox: SelectedMailbox) => Promise<T>,
  opts: { uidValidity?: number; retry?: boolean; opened?: Opened } = {},
): Promise<T> {
  return withImap(
    accountId,
    async (client) =>
      fn(client, await Effect.runPromise(selectFolder(client, path, opts.uidValidity))),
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
  if (connection.command) await Effect.runPromise(Deferred.await(connection.command));
}

export async function closeImapConnections(): Promise<void> {
  await Promise.all([...sockets().connections.keys()].map(closeImap));
}

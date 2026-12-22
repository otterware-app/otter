import { openImap as connectImap } from "../../protocols/imap/client.ts";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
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
import type { ImapSettings } from "@otter/contracts";

import { mailActivity, requestSignal } from "../../activity.ts";
import { attempt, evaluate } from "@otter/runtime/effects";
import { platform } from "@otter/runtime/platform";
import { throwIfAborted, unlessAborted } from "@otter/runtime/pool";
import { CurrentLane } from "@otter/runtime/connections/requests";
import {
  ImapClient,
  ImapError,
  MailProtocolError,
  type ImapFolder,
  type MailboxStatus,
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
  scope?: Scope.Closeable;
  busy: boolean;
  /** Settles once the command under way has used its answer. */
  command?: Deferred.Deferred<void>;
  closed: boolean;
  retire?: boolean;
  waiting: Set<Deferred.Deferred<void, SyncCancelled>>[];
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

export const imapAccess = Effect.fnUntraced(function* (
  accountId: string,
): Effect.fn.Return<ImapAccess, Error | NeedsPassword> {
  yield* evaluate(() => assertMailboxActive(accountId));
  const owner = captureMailbox(accountId);
  const account = yield* attempt(() => getAccount(accountId));
  return yield* evaluate(() => {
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
  });
});
export const accessFor = (accountId: string) => Effect.runPromise(imapAccess(accountId));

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

export function tagFailure(err: unknown, host: string, user: string): void {
  if (err instanceof MailProtocolError && !failedServer.has(err)) {
    failedServer.set(err, { host, user });
  }
}

export const openImap = Effect.fnUntraced(function* (
  accountId: string,
): Effect.fn.Return<ImapClient, Error | ImapError | NeedsPassword, Scope.Scope> {
  const credentials = yield* imapAccess(accountId);
  const check = Effect.suspend(() =>
    credentials.current() ? Effect.void : Effect.fail(new SyncCancelled(accountId)),
  );
  return yield* Effect.gen(function* () {
    yield* check;
    const client = yield* connectImap(imapOptions(credentials));
    yield* check;
    yield* client.enable(["CONDSTORE", "QRESYNC"]);
    yield* check;
    yield* evaluate(() => noteSharedFolders(accountId, client.supportsNamespaces));
    return client;
  }).pipe(
    Effect.tapError((err) =>
      Effect.sync(() => {
        noteSignInFailure(accountId, credentials, err);
        tagFailure(err, credentials.settings.imap.host, credentials.settings.username);
      }),
    ),
  );
});

function drop(connection: Connection) {
  const scope = connection.scope;
  connection.client = null;
  connection.scope = undefined;
  if (scope) Effect.runSync(Scope.close(scope, Exit.void));
}

/** After the device slept, a kept connection's socket is likely dead: the next command opens a new one. */
function closeIdleConnections(connections: Map<string, Connection>): void {
  for (const connection of connections.values()) {
    if (connection.busy || !connection.client) continue;
    connection.idle?.interruptUnsafe();
    drop(connection);
  }
}

function connectionFor(accountId: string): Connection {
  const active = sockets();
  const { connections } = active;
  active.stopResume ??= platform().onResume(() => closeIdleConnections(connections));
  let connection = connections.get(accountId);
  if (!connection) {
    connection = {
      client: null,
      busy: false,
      waiting: Object.keys(RANK).map(() => new Set<Deferred.Deferred<void, SyncCancelled>>()),
      closed: false,
    };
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
    const waiting = connection.waiting[rank]!;
    const turn = Deferred.makeUnsafe<void, SyncCancelled>();
    waiting.add(turn);
    return Deferred.await(turn).pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          if (!waiting.delete(turn)) release(accountId, connection);
        }),
      ),
    );
  });

function release(accountId: string, connection: Connection): void {
  if (connection.closed) return;
  for (const lane of connection.waiting) {
    const next = lane.values().next().value;
    if (!next) continue;
    lane.delete(next);
    Deferred.doneUnsafe(next, Effect.void);
    return;
  }
  connection.busy = false;
  connection.idle?.interruptUnsafe();
  if (connection.retire) {
    Effect.runFork(closeImap(accountId));
    return;
  }
  if (!connection.client) return;
  connection.idle = Effect.runFork(
    Effect.gen(function* () {
      yield* Effect.sleep(IDLE_CLOSE_MS);
      if (connection.busy || !connection.client) return;
      const client = connection.client;
      const scope = connection.scope;
      connection.client = null;
      connection.scope = undefined;
      yield* client
        .logout()
        .pipe(Effect.ensuring(scope ? Scope.close(scope, Exit.void) : Effect.void));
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
export const useImapClient = Effect.fnUntraced(function* <A>(
  accountId: string,
  use: (client: ImapClient) => Effect.Effect<A, Error>,
  { retry = true, opened }: Use = {},
): Effect.fn.Return<A, Error | FolderGone | FolderChanged | ImapError> {
  const lane = yield* CurrentLane;
  const signal = opened?.signal ?? (lane ? requestSignal(mailActivity(accountId)) : undefined);
  yield* evaluate(() => {
    throwIfAborted(signal);
    assertMailboxActive(accountId);
  });
  const owner = captureMailbox(accountId);
  const connection = connectionFor(accountId);
  const assertActive = evaluate(() => {
    throwIfAborted(signal);
    owner.assertActive();
    assertMailboxActive(accountId);
    if (connection.closed) throw new SyncCancelled(accountId);
  });

  const open = Effect.gen(function* () {
    yield* assertActive;
    drop(connection);
    const scope = yield* Scope.make();
    const client = yield* openImap(accountId).pipe(
      Scope.provide(scope),
      Effect.tap(() => assertActive),
      Effect.onError(() => Scope.close(scope, Exit.void)),
    );
    connection.scope = scope;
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
    return yield* run.pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          if (!connection.client?.isOpen) drop(connection);
        }),
      ),
      Effect.retry({
        schedule: Schedule.recurs(1),
        while: (error) =>
          reused && retry && isConnectionFailure(error) ? open.pipe(Effect.as(true)) : false,
      }),
    );
  });
  const explain = Effect.fnUntraced(function* (error: Error) {
    if (connection.closed) return yield* Effect.fail(new SyncCancelled(accountId));
    if (owner.current() && !signal?.aborted) {
      const access = yield* imapAccess(accountId).pipe(Effect.orElseSucceed(() => null));
      if (access) tagFailure(error, access.settings.imap.host, access.settings.username);
    }
    return yield* Effect.fail(error);
  });
  // Closing the socket is what stops a command that was sent.
  const rank = RANK[opened ? "opened" : (lane ?? "user")];
  const turn = Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      yield* restore(acquire(accountId, connection, rank));
      connection.idle?.interruptUnsafe();
      return yield* restore(session.pipe(Effect.catch(explain))).pipe(
        Effect.onInterrupt(() => Effect.sync(() => drop(connection))),
        Effect.ensuring(Effect.sync(() => release(accountId, connection))),
      );
    }),
  );
  return yield* unlessAborted(turn, signal);
});

/** A folder was recreated (new UIDVALIDITY) while we worked in it: the next sync starts it over. */
export class FolderChanged extends Data.TaggedError("FolderChanged")<{ path: string }> {
  override get message() {
    return `${this.path} changed on the server; syncing it again.`;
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
): Effect.fn.Return<SelectedMailbox, Error | FolderGone | FolderChanged | ImapError> {
  const selected = client.mailbox;
  const mailbox =
    selected?.path === path && !selected.readOnly
      ? selected
      : yield* client
          .select(path)
          .pipe(
            Effect.mapError((error) =>
              error.status === "NO" ? new FolderGone({ path, cause: error }) : error,
            ),
          );
  if (uidValidity !== undefined && mailbox.uidValidity !== uidValidity)
    return yield* Effect.fail(new FolderChanged({ path }));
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
  const found = yield* client.search({ messageId: header, deleted: false });
  if (found.length === 0) return [];
  const fetched = yield* client.fetch(found, { envelope: true });
  return fetched
    .filter((m) => m.envelope?.messageId?.trim() === header)
    .map((m) => m.uid)
    .sort((a, b) => a - b);
});

export const inFolder = <T>(
  accountId: string,
  path: string,
  fn: (client: ImapClient, mailbox: SelectedMailbox) => Effect.Effect<T, Error>,
  uidValidity: number,
) =>
  useImapClient(accountId, (client) =>
    selectFolder(client, path, uidValidity).pipe(Effect.flatMap((box) => fn(client, box))),
  );

// Do not tear down the command socket under a write the server may have accepted.
export function suspendImap(accountId: string) {
  const connection = sockets().connections.get(accountId);
  if (!connection) return;
  if (connection.busy) connection.retire = true;
  else Effect.runFork(closeImap(accountId));
}

export function suspendImapConnections() {
  for (const id of sockets().connections.keys()) suspendImap(id);
}

export const closeImap = Effect.fnUntraced(function* (accountId: string) {
  const active = sockets();
  const { connections } = active;
  const connection = connections.get(accountId);
  if (!connection) return;
  connections.delete(accountId);
  connection.closed = true;
  connection.idle?.interruptUnsafe();
  for (const lane of connection.waiting) {
    for (const turn of lane) Deferred.doneUnsafe(turn, Effect.fail(new SyncCancelled(accountId)));
    lane.clear();
  }
  drop(connection);
  if (connections.size === 0) {
    active.stopResume?.();
    active.stopResume = undefined;
  }
  // An accepted command can still be applying its result to SQLite as the socket closes.
  if (connection.command) yield* Deferred.await(connection.command);
});

export function closeImapConnections(): Promise<void> {
  return Effect.runPromise(
    Effect.forEach([...sockets().connections.keys()], closeImap, {
      concurrency: "unbounded",
      discard: true,
    }),
  );
}

export function useImap<A>(
  accountId: string,
  use: (client: {
    sharedFolders: () => Promise<ImapFolder[]>;
    list: () => Promise<ImapFolder[]>;
    status: (path: string) => Promise<MailboxStatus>;
  }) => Effect.Effect<A, Error>,
) {
  return useImapClient(accountId, (client) =>
    use({
      sharedFolders: () => Effect.runPromise(client.sharedFolders()),
      list: () => Effect.runPromise(client.list()),
      status: (path) => Effect.runPromise(client.status(path)),
    }),
  );
}

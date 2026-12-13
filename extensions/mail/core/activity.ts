import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { captureMailbox } from "@otter/runtime/connections/account-store";
import { mailEnabled } from "./visibility.ts";
import { backendCache } from "@otter/runtime/cache";
import { SyncCancelled } from "@otter/runtime/connections/requests";
import {
  mailboxSession,
  mailboxState,
  type MailboxSession,
} from "@otter/runtime/connections/session";

// Stopping Mail can retire reads and watchers without invalidating the connection
// used by Calendar, credential updates or already accepted delivery.
const work = backendCache(() => new Map<string, MailboxSession>());

export function mailActivity(accountId: string): MailboxSession {
  const active = work();
  const prior = active.get(accountId);
  if (prior?.current()) return prior;
  const connection = mailboxSession(accountId);
  const session: MailboxSession = {
    accountId,
    scope: Scope.forkUnsafe(connection.scope),
    current: () => active.get(accountId) === session && connection.current(),
    assertActive() {
      if (!session.current()) throw new SyncCancelled(accountId);
    },
  };
  active.set(accountId, session);
  return session;
}

export function captureMailActivity(accountId: string) {
  if (!mailEnabled(accountId)) return;
  const owner = captureMailbox(accountId);
  const session = mailActivity(accountId);
  return {
    current: () => owner.current() && session.current(),
    assertActive() {
      owner.assertActive();
      session.assertActive();
    },
  };
}

export const activeMailboxes = () => work().keys();
export const currentActivity = (accountId: string) => work().get(accountId);

export function stopMailActivity(accountId: string) {
  const session = work().get(accountId);
  if (!session) return;
  work().delete(accountId);
  return Effect.runPromise(Scope.close(session.scope, Exit.void));
}

const cancellation = mailboxState((): { signal?: AbortSignal } => ({}));

export function requestSignal(owner: MailboxSession, signal?: AbortSignal) {
  const state = cancellation(owner);
  if (!state.signal) {
    const controller = new AbortController();
    Effect.runSync(
      Scope.addFinalizer(
        owner.scope,
        Effect.sync(() => controller.abort(new SyncCancelled(owner.accountId))),
      ),
    );
    state.signal = controller.signal;
  }
  return signal ? AbortSignal.any([signal, state.signal]) : state.signal;
}

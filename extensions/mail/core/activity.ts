import { undisturbed } from "@otter/runtime/sql-client";
import { evaluate } from "@otter/runtime/effects";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { captureMailbox } from "@otter/runtime/connections/account-store";
import { mailEnabled } from "./visibility.ts";
import { backendCache } from "@otter/runtime/cache";
import { SyncCancelled } from "@otter/runtime/connections/requests";
import { mailboxSession, type MailboxSession } from "@otter/runtime/connections/session";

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
  if (!session) return Effect.void;
  work().delete(accountId);
  return Scope.close(session.scope, Exit.void);
}

/** A direct caller can outlive Mail. Either owner can stop the request. */
export const duringActivity = Effect.fnUntraced(function* <A, E>(
  owner: MailboxSession,
  work: Effect.Effect<A, E>,
) {
  const fiber = yield* Effect.forkIn(work, owner.scope, { startImmediately: true });
  const result = yield* Fiber.await(fiber).pipe(Effect.onInterrupt(() => Fiber.interrupt(fiber)));
  if (Exit.isFailure(result) && Cause.hasInterruptsOnly(result.cause))
    return yield* Effect.fail(new SyncCancelled(owner.accountId));
  return yield* result;
});

export const readFor = <A, E>(
  owner: Pick<MailboxSession, "assertActive">,
  read: Effect.Effect<A, E>,
) => undisturbed(Effect.andThen(evaluate(owner.assertActive), read));

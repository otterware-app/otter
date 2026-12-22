import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";

import { backendCache } from "../cache.ts";
import { SyncCancelled } from "./requests.ts";

export type MailboxSession = {
  accountId: string;
  scope: Scope.Closeable;
  current(): boolean;
  assertActive(): void;
};

const sessions = backendCache(() => new Map<string, MailboxSession>());

/** Removing and re-adding the same address creates a different owner for outstanding work. */
export function mailboxSession(accountId: string): MailboxSession {
  const prior = sessions().get(accountId);
  if (prior) return prior;
  const session: MailboxSession = {
    accountId,
    scope: Scope.makeUnsafe(),
    current: () => sessions().get(accountId) === session,
    assertActive() {
      if (!session.current()) throw new SyncCancelled(accountId);
    },
  };
  sessions().set(accountId, session);
  return session;
}

export function mailboxState<A extends object>(create: () => A) {
  const values = new WeakMap<MailboxSession, A>();
  return (session: MailboxSession) => {
    let value = values.get(session);
    if (!value) {
      value = create();
      values.set(session, value);
    }
    return value;
  };
}

export const closeMailboxEffect = Effect.fnUntraced(function* (accountId: string) {
  const session = sessions().get(accountId);
  if (!session) return;
  sessions().delete(accountId);
  yield* Scope.close(session.scope, Exit.void);
});
export const closeMailbox = (id: string) => Effect.runPromise(closeMailboxEffect(id));
export const closeMailboxesEffect = Effect.suspend(() =>
  Effect.forEach([...sessions().keys()], closeMailboxEffect, {
    concurrency: "unbounded",
    discard: true,
  }),
);
export const closeMailboxes = () => Effect.runPromise(closeMailboxesEffect);

import { mailboxSession, mailboxState } from "@otter/runtime/connections/session";
import { SyncCancelled } from "@otter/runtime/connections/requests";

const watches = mailboxState(() => ({ revision: 0 }));

export function calendarGuard(accountId: string, assertActive?: () => void) {
  const owner = mailboxSession(accountId);
  return () => {
    owner.assertActive();
    assertActive?.();
  };
}

/** A calendar can be switched off and back on while its mailbox stays connected. */
export function beginCalendarWatch(accountId: string, assertActive?: () => void) {
  const owner = mailboxSession(accountId);
  const check = calendarGuard(accountId, assertActive);
  check();
  const state = watches(owner);
  const revision = ++state.revision;
  return {
    owner,
    check() {
      check();
      if (state.revision !== revision) throw new SyncCancelled(accountId);
    },
  };
}

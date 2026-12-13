import { getOtterUser } from "../identity/otter-account.ts";
import { AccountChanged, activeAccountDataId, captureAccount } from "../runtime/account-copy.ts";
import { captureBackend } from "../runtime/cache.ts";

export const preferenceOwner = () => (getOtterUser() ? activeAccountDataId() : undefined);

export function checkPreferenceOwner(expected: string | null | undefined) {
  if (expected !== undefined && expected !== (preferenceOwner() ?? null))
    throw new AccountChanged();
}

/** Signing in to the same account after expiry is a new session. */
export function preferenceSession() {
  const host = captureBackend();
  const sameCopy = captureAccount();
  const user = getOtterUser();
  const current = () => host() && sameCopy() && user === getOtterUser();
  return {
    user,
    current,
    assertActive() {
      if (!current()) throw new AccountChanged();
    },
  };
}

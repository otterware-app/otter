import { maillessAccounts } from "./accounts/account-store.ts";

let turnedOff = new Set<string>();

/** The synchronized mailbox preference leaves calendar-only sign-ins out of Mail as well. */
export const turnedOffMailboxes = (): ReadonlySet<string> =>
  new Set([...turnedOff, ...maillessAccounts()]);

export function updateVisibility(value: string | undefined) {
  let off: string[] = [];
  try {
    const parsed = (JSON.parse(value ?? "{}") as { off?: unknown }).off;
    if (Array.isArray(parsed))
      off = parsed.filter((entry): entry is string => typeof entry === "string");
  } catch {
    // An unreadable preference leaves every mailbox on.
  }
  const was = turnedOff;
  turnedOff = new Set(off);
  return { was, turnedOff };
}

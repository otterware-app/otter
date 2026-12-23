import * as S from "effect/Schema";
import { isUserExtensionEnabled } from "@otter/runtime/modules";
import { UserError } from "@otter/runtime/logger";
import { manifest } from "../manifest.ts";
import { backendState } from "@otter/runtime/scope";
import { grantsService, maillessAccounts } from "@otter/runtime/connections/account-store";

const readVisibility = S.decodeUnknownSync(S.Struct({ off: S.optional(S.Unknown) }));
const visibility = backendState(() => ({ off: new Set<string>() }));

/** The synchronized mailbox preference leaves calendar-only sign-ins out of Mail as well. */
export const turnedOffMailboxes = (): ReadonlySet<string> =>
  new Set([...visibility.current().off, ...maillessAccounts()]);

export function updateVisibility(value: string | undefined) {
  let off: string[] = [];
  try {
    const parsed = readVisibility(JSON.parse(value ?? "{}")).off;
    if (Array.isArray(parsed))
      off = parsed.filter((entry): entry is string => typeof entry === "string");
  } catch {
    // An unreadable preference leaves every mailbox on.
  }
  const state = visibility.current();
  const was = state.off;
  state.off = new Set(off);
  return { was, turnedOff: state.off };
}

export const mailAvailable = () => isUserExtensionEnabled(manifest);
export const mailEnabled = (id: string) =>
  mailAvailable() && !visibility.current().off.has(id) && grantsService(id, "mail");

export function assertMailEnabled(id: string) {
  if (!mailEnabled(id)) throw new UserError("Mail is turned off for this account.");
  return id;
}

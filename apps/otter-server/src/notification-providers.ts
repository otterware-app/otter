import type { Env } from "./env.ts";
import { type IncomingMessage } from "./incoming.ts";
import type { Connection } from "./notification-connections.ts";
import { gmailEligible } from "./gmail-incoming.ts";
import { outlookEligible } from "./outlook-incoming.ts";
import { imapEligible } from "./imap-incoming.ts";

/** Recheck immediately before APNs: mail read/deleted/moved during burst coalescing must not alert. */
export async function stillEligible(
  env: Env,
  row: Connection,
  message: IncomingMessage,
  mode: "inbox" | "all",
): Promise<boolean> {
  switch (row.provider) {
    case "gmail":
      return gmailEligible(env, row, message, mode);
    case "outlook":
      return outlookEligible(env, row, message, mode);
    case "imap":
      return imapEligible(env, row, message, mode);
  }
}

export { type IncomingMessage, type MailCursor, type Alert, type CheckResult } from "./incoming.ts";
export { gmailCheck } from "./gmail-incoming.ts";
export { outlookCheck } from "./outlook-incoming.ts";
export { imapCheck } from "./imap-incoming.ts";

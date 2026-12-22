import type { D1Client } from "@effect/sql-d1/D1Client";
import * as Effect from "effect/Effect";
import type { Env } from "./env.ts";
import { type IncomingMessage } from "./incoming.ts";
import type { Connection, NotificationFailure } from "./notification-connections.ts";
import { gmailEligible } from "./gmail-incoming.ts";
import { outlookEligible } from "./outlook-incoming.ts";
import { imapEligible } from "./imap-incoming.ts";

/** Recheck immediately before APNs: mail read/deleted/moved during burst coalescing must not alert. */
export const stillEligible = Effect.fnUntraced(function* (
  env: Env,
  row: Connection,
  message: IncomingMessage,
  mode: "inbox" | "all",
): Effect.fn.Return<boolean, Error | NotificationFailure, D1Client> {
  switch (row.provider) {
    case "gmail":
      return yield* gmailEligible(env, row, message, mode);
    case "outlook":
      return yield* outlookEligible(env, row, message, mode);
    case "imap":
      return yield* imapEligible(env, row, message, mode);
  }
});

export { type IncomingMessage, type MailCursor, type CheckResult } from "./incoming.ts";
export { gmailCheck } from "./gmail-incoming.ts";
export { outlookCheck } from "./outlook-incoming.ts";
export { imapCheck } from "./imap-incoming.ts";

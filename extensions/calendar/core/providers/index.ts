import {
  grantsService,
  isAccountId,
  providerKindOf,
} from "@otter/runtime/connections/account-store";
import type { MailAccount } from "@otter/contracts/mail-model";
import * as google from "./google.ts";
import * as microsoft from "./microsoft.ts";
import { isUserExtensionEnabled } from "@otter/runtime/modules";
import { manifest } from "../../manifest.ts";
import { calendarRuntime } from "../session.ts";
import type { CalendarProvider } from "./provider.ts";

export function calendarProvider(account: MailAccount | string): CalendarProvider | undefined {
  if (typeof account === "string" && !isAccountId(account)) return;
  const id = typeof account === "string" ? account : account.id;
  if (
    !isUserExtensionEnabled(manifest) ||
    calendarRuntime.current().turnedOff.has(id) ||
    !grantsService(account, "calendar")
  )
    return;
  return providerForAccount(account);
}

export function providerForAccount(account: MailAccount | string): CalendarProvider | undefined {
  const kind = typeof account === "string" ? providerKindOf(account) : account.provider;
  if (kind === "imap") return;
  return kind === "outlook" ? microsoft : google;
}

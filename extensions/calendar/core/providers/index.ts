import {
  grantsService,
  isAccountId,
  providerKindOf,
} from "@otter/runtime/connections/account-store";
import { errorKind, isNetworkError, tier } from "@otter/runtime/connections/graph";
import { SIGNED_OUT_MESSAGE } from "@otter/runtime/identity/google";
import type { ErrorKind } from "@otter/runtime/connections/requests";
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
    calendarRuntime().turnedOff.has(id) ||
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

// Outlook shares its Graph budget with Mail. Google Calendar has its own quota.
export function runInBackground<T>(accountId: string, run: () => Promise<T>): Promise<T> {
  return providerKindOf(accountId) === "outlook" ? tier().run("sync", run) : run();
}

export function calendarErrorKind(accountId: string, error: unknown): ErrorKind | null {
  if (providerKindOf(accountId) === "outlook") return errorKind(error);
  if (isNetworkError(error)) return "network";
  if (String(error).includes(SIGNED_OUT_MESSAGE)) return "auth";
  return null;
}
